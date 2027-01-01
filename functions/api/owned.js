// The owner's collection (/collection). The page matches sales to cards (site/collection-math.js); this keeps the records.
// GET [?saved=1]  -> { cards, sales, listings, buys, bought, ebay }   sales and listings are the owner's own, friends' are left out
// POST { action, ... }, see ACTIONS
import { isOwner, json, getDoc, putDoc } from "../_lib/auth.js";
import { cdb, cents, newId, sync, syncIfStale, ebayStatus } from "../_lib/consign.js";
import { ownedDb } from "../_lib/owned.js";
import { MAIL, syncBuys, buysStatus, lookUp, copyPhotos, dropPhotos } from "../_lib/buys.js";

const LOOK_BACK = 45 * 864e5;                 // sales this much older than the list are still offered, never taken off by themselves
const str = (v, n) => String(v ?? "").trim().slice(0, n);
const tabIs = (v) => (v === "bowman" || v === "main" ? v : null);      // empty: the page goes by the card's name (tabOf)
const whole = (v) => (Number.isInteger(v) ? v : null);
const dayOf = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || "")); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], 18) : null; };

async function saleRows(env, DB, since) {
  await cdb(env);
  const [ebay, collx] = await Promise.all([
    DB.prepare(`SELECT 'ebay:' || e.item_id || ':' || e.order_id AS key, e.item_id AS ebayId, e.title, e.image, e.sale, e.sale - COALESCE(e.fees, 0) AS net, e.sold_at AS soldAt
      FROM cs_ebay e LEFT JOIN cs_items i ON i.ebay_id = e.item_id WHERE i.id IS NULL AND e.sale IS NOT NULL AND e.order_id IS NOT NULL AND e.sold_at >= ?`).bind(since).all(),
    DB.prepare("SELECT key, title, sale, net, sold_at AS soldAt FROM owned_collx WHERE sold_at >= ?").bind(since).all(),
  ]);
  return [...ebay.results.map((s) => ({ ...s, platform: "ebay" })), ...collx.results.map((s) => ({ ...s, platform: "collx" }))];
}
async function state(env) {
  const DB = await ownedDb(env);
  const cards = (await DB.prepare(`SELECT id, title, player, qty, paid, bought_at AS boughtAt, value, note, src, who, ebay_id AS ebayId, sold_at AS soldAt, platform, sale, net,
    sale_key AS saleKey, buy_key AS buyKey, tab, photos, photo_try AS photoTry, added FROM owned ORDER BY added DESC, rowid`).all()).results.map((c) => ({ ...c, photos: c.photos ? JSON.parse(c.photos) : [] }));
  const own = cards.filter((c) => !c.soldAt);
  const since = own.reduce((a, c) => Math.min(a, c.added), Infinity) - LOOK_BACK;
  const used = new Set([...cards.map((c) => c.saleKey), ...(await DB.prepare("SELECT key FROM owned_skips").all()).results.map((r) => r.key)]);
  const sales = own.length ? (await saleRows(env, DB, since)).filter((s) => !used.has(s.key)) : [];
  const listings = own.length ? (await DB.prepare(`SELECT e.item_id AS ebayId, e.title, e.price, e.url, e.image FROM cs_ebay e LEFT JOIN cs_items i ON i.ebay_id = e.item_id
    WHERE i.id IS NULL AND e.state = 'active' LIMIT 3000`).all()).results : [];
  // Purchases still to decide on, and ones refunded after they were added.
  const buys = (await DB.prepare(`SELECT key, platform, item, title, qty, cost, at, cat, pics, looked, done, dead FROM owned_buys b WHERE (done = '' AND dead = 0 AND at >= ?)
    OR (done = 'added' AND dead = 1 AND EXISTS (SELECT 1 FROM owned o WHERE o.buy_key = b.key AND o.sold_at IS NULL)) ORDER BY at DESC LIMIT 300`).bind(Date.now() - 120 * 864e5).all()).results.map((b) => ({ ...b, pics: b.pics ? JSON.parse(b.pics) : [] }));
  const { connected, lastSync, error } = await ebayStatus(env);
  return { cards, sales, listings, buys, bought: await buysStatus(env), ebay: { connected, lastSync, error } };
}

// Statements that mark `n` copies of a card sold. Some of several copies: the rest stay, the sold ones become their own row.
function sell(DB, c, n, s) {
  const now = Date.now(), v = [s.soldAt, s.platform, s.sale, s.net, s.key || null, now];
  if (n >= c.qty) return [DB.prepare("UPDATE owned SET sold_at = ?, platform = ?, sale = ?, net = ?, sale_key = ?, updated = ? WHERE id = ? AND sold_at IS NULL").bind(...v, c.id)];
  return [
    DB.prepare(`INSERT INTO owned (id, title, player, qty, paid, bought_at, value, note, src, who, buy_key, tab, photos, photo_try, sold_at, platform, sale, net, sale_key, updated, added)
      SELECT ?, title, player, ?, paid, bought_at, value, note, src, who, buy_key, tab, photos, photo_try, ?, ?, ?, ?, ?, ?, added FROM owned WHERE id = ?`).bind(newId(), n, ...v, c.id),
    DB.prepare("UPDATE owned SET qty = qty - ?, updated = ? WHERE id = ?").bind(n, now, c.id),
  ];
}
const mine = async (DB, id) => {
  const c = await DB.prepare("SELECT * FROM owned WHERE id = ?").bind(String(id)).first();
  if (!c) throw new Error("That card is gone. Reload and try again.");
  return c;
};
const fields = (b) => {
  const title = str(b.title, 200), money = (v, what) => { if (v == null || v === "") return null; const c = cents(v); if (c == null || c < 0) throw new Error(`Enter ${what} in dollars.`); return c; };
  if (!title) throw new Error("Name the card.");
  const qty = Math.round(+b.qty || 1); if (qty < 1 || qty > 9999) throw new Error("How many do you have?");
  return { title, player: str(b.player, 80), qty, paid: money(b.paid, "what you paid"), bought: dayOf(b.bought), value: money(b.value, "the market value"), note: str(b.note, 300), tab: tabIs(b.tab), ebay: (/\d{9,15}/.exec(String(b.ebayId || "")) || [])[0] || null };
};

// Deletes cards, and their photos when no other card shows them.
async function drop(DB, env, where, arg) {
  const gone = (await DB.prepare(`DELETE FROM owned WHERE ${where} RETURNING photos`).bind(arg).all()).results;
  await dropPhotos(env, [...new Set(gone.flatMap((c) => (c.photos ? JSON.parse(c.photos) : [])))]);
}

const ACTIONS = {
  // A spreadsheet, already read and compared by the page (whatsNew): cards to add (some already sold), cards the list says
  // sold, newer market values, and unsold cards to delete because they're no longer in it.
  async load(DB, b, env) {
    const now = Date.now(), arr = (x) => (Array.isArray(x) ? x : []).slice(0, 2000), list = arr(b.cards).map((c) => ({ id: newId(), title: str(c.title, 200), player: str(c.player, 80), qty: Math.max(1, Math.min(9999, whole(c.qty) || 1)),
      paid: whole(c.paid), bought: whole(c.boughtAt), value: whole(c.value), note: str(c.note, 300), src: str(c.src, 300), tab: tabIs(c.tab), soldAt: whole(c.soldAt), sale: whole(c.soldAt) ? whole(c.sale) : null })).filter((c) => c.title);
    if (list.length) await DB.prepare(`INSERT INTO owned (id, title, player, qty, paid, bought_at, value, note, src, tab, sold_at, sale, added, updated)
      SELECT value ->> 'id', value ->> 'title', value ->> 'player', value ->> 'qty', value ->> 'paid', value ->> 'bought', value ->> 'value', value ->> 'note', value ->> 'src', value ->> 'tab', value ->> 'soldAt', value ->> 'sale', ?, ? FROM json_each(?)`).bind(now, now, JSON.stringify(list)).run();
    if (arr(b.update).length) await DB.prepare("UPDATE owned SET value = u.v, updated = ? FROM (SELECT value ->> 'id' AS id, value ->> 'value' AS v FROM json_each(?)) u WHERE owned.id = u.id").bind(now, JSON.stringify(arr(b.update).map((u) => ({ id: String(u.id), value: whole(u.value) })))).run();
    // Cards that came in as purchases and are now on the list too: remember which row is which.
    if (arr(b.link).length) await DB.prepare("UPDATE owned SET src = u.s FROM (SELECT value ->> 'id' AS id, value ->> 'src' AS s FROM json_each(?)) u WHERE owned.id = u.id").bind(JSON.stringify(arr(b.link).map((u) => ({ id: String(u.id), src: str(u.src, 300) })))).run();
    for (const s of arr(b.sell).slice(0, 200)) {
      const c = await DB.prepare("SELECT * FROM owned WHERE id = ? AND sold_at IS NULL").bind(String(s.id)).first();
      if (c) await DB.batch(sell(DB, c, whole(s.qty) || 1, { soldAt: whole(s.soldAt) || now, platform: null, sale: whole(s.sale), net: null }));
    }
    if (arr(b.remove).length) await drop(DB, env, "sold_at IS NULL AND id IN (SELECT value FROM json_each(?))", JSON.stringify(arr(b.remove).map(String)));
  },
  async add(DB, b) {
    const v = fields(b), now = Date.now();
    await DB.prepare("INSERT INTO owned (id, title, player, qty, paid, bought_at, value, note, ebay_id, tab, added, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(newId(), v.title, v.player, v.qty, v.paid, v.bought, v.value, v.note, v.ebay, v.tab, now, now).run();
  },
  async edit(DB, b) {
    const c = await mine(DB, b.id), v = fields(b);
    await DB.prepare("UPDATE owned SET title = ?, player = ?, qty = ?, paid = ?, bought_at = ?, value = ?, note = ?, ebay_id = ?, tab = ?, updated = ? WHERE id = ?")
      .bind(v.title, v.player, v.qty, v.paid, v.bought, v.value, v.note, v.ebay, v.tab, Date.now(), c.id).run();
  },
  // Sold by hand: a CollX or in-person sale. `sale` and `received` are for all the copies sold.
  async sold(DB, b) {
    const c = await mine(DB, b.id), got = cents(b.received), sale = cents(b.sale) ?? got, n = Math.round(+b.qty || 1);
    if (c.sold_at) throw new Error("That card is already sold.");
    if (got == null || got < 0) throw new Error("Enter what you received after fees.");
    if (n < 1 || n > c.qty) throw new Error(`You have ${c.qty} of these.`);
    await DB.batch(sell(DB, c, n, { soldAt: dayOf(b.soldAt) || Date.now(), platform: ["ebay", "collx", "other"].includes(b.platform) ? b.platform : "other", sale, net: got }));
  },
  // Sales matched to cards: [{ key, ids }]. An id listed twice is two copies. The money is shared evenly, to the cent.
  async match(DB, b, env) {
    const used = new Set((await DB.prepare("SELECT sale_key FROM owned WHERE sale_key IS NOT NULL").all()).results.map((r) => r.sale_key));
    const sales = new Map((await saleRows(env, DB, 0)).map((s) => [s.key, s]));
    const own = new Map((await DB.prepare("SELECT * FROM owned WHERE sold_at IS NULL").all()).results.map((c) => [c.id, c])), stmts = [];
    for (const m of (Array.isArray(b.matches) ? b.matches : []).slice(0, 500)) {
      const s = sales.get(m.key), ids = (Array.isArray(m.ids) ? m.ids : []).slice(0, 100); if (!s || used.has(s.key) || !ids.length) continue;
      const count = new Map(); for (const id of ids) count.set(id, (count.get(id) || 0) + 1);
      if ([...count].some(([id, n]) => !(own.get(id)?.qty >= n))) continue;           // sold or removed in the meantime
      let i = 0; const share = (total, from, n) => Math.round(total * (from + n) / ids.length) - Math.round(total * from / ids.length);
      for (const [id, n] of count) {
        const c = own.get(id);
        stmts.push(...sell(DB, c, n, { ...s, sale: share(s.sale, i, n), net: share(s.net ?? s.sale, i, n) }));
        i += n; c.qty -= n;
      }
      used.add(s.key);
    }
    for (let i = 0; i < stmts.length; i += 80) await DB.batch(stmts.slice(i, i + 80));
  },
  // Which of several players with one name is on this card (MLB's player id), for every copy of it.
  async who(DB, b) {
    const c = await mine(DB, b.id); if (!whole(b.who)) throw new Error("Pick a player.");
    await DB.prepare("UPDATE owned SET who = ?, updated = ? WHERE title = ?").bind(b.who, Date.now(), c.title).run();
  },
  async skip(DB, b) { await DB.prepare("INSERT OR IGNORE INTO owned_skips (key) VALUES (?)").bind(str(b.key, 120)).run(); },
  // Put a sold card back. Its sale isn't offered again, or the page would take the card straight off.
  async back(DB, b) {
    const c = await mine(DB, b.id);
    await DB.batch([...(c.sale_key ? [DB.prepare("INSERT OR IGNORE INTO owned_skips (key) VALUES (?)").bind(c.sale_key)] : []),
      DB.prepare("UPDATE owned SET sold_at = NULL, platform = NULL, sale = NULL, net = NULL, sale_key = NULL, updated = ? WHERE id = ?").bind(Date.now(), c.id)]);
  },
  async remove(DB, b, env) { await drop(DB, env, "id = ?", String(b.id)); },
  // Purchases the page has decided on: { add: [keys], same: [{ key, id }] (the card was already here), no: [keys] }.
  async buy(DB, b) {
    const now = Date.now(), list = (x) => (Array.isArray(x) ? x : []).slice(0, 300), stmts = [], done = (v, k) => DB.prepare("UPDATE owned_buys SET done = ? WHERE key = ? AND done = ''").bind(v, k);
    for (const k of list(b.add).map(String)) stmts.push(DB.prepare(`INSERT INTO owned (id, title, player, qty, paid, bought_at, photos, buy_key, added, updated)
      SELECT ?, title, player, qty, CAST(ROUND(cost * 1.0 / qty) AS INTEGER), at, pics, key, ?, ? FROM owned_buys WHERE key = ? AND done = ''`).bind(newId(), now, now, k), done("added", k));
    for (const s of list(b.same)) stmts.push(DB.prepare(`UPDATE owned SET buy_key = b.key, photos = COALESCE(owned.photos, b.pics), updated = ? FROM (SELECT key, pics FROM owned_buys WHERE key = ? AND done = '') b
      WHERE owned.id = ? AND owned.buy_key IS NULL`).bind(now, String(s.key), String(s.id)), done("have", String(s.key)));
    for (const k of list(b.no).map(String)) stmts.push(done("no", k));
    for (let i = 0; i < stmts.length; i += 80) await DB.batch(stmts.slice(i, i + 80));
  },
  // A refunded purchase: take the card off, or keep it.
  async refund(DB, b, env) {
    const k = String(b.key);
    await DB.prepare("UPDATE owned_buys SET done = ? WHERE key = ? AND dead = 1").bind(b.keep ? "kept" : "no", k).run();
    if (!b.keep) await drop(DB, env, "sold_at IS NULL AND buy_key = ?", k);
  },
  async look(DB, b, env) { await lookUp(env); },
  async photos(DB, b, env) { await copyPhotos(env); },
  // The key inside the Gmail script that sends CollX purchases. `fresh` makes a new one, so an old script stops working.
  async mailKey(DB, b, env) {
    let d = await getDoc(env, MAIL);
    if (!d?.key || b.fresh) await putDoc(env, MAIL, (d = { key: newId(24) }));
    return { mailKey: d.key };
  },
};

export async function onRequest({ request, env }) {
  if (!env.DB) return json({ error: "Site setup is missing: DB (D1 database binding)" }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  if (request.method === "GET") {
    const q = new URL(request.url).searchParams, s = await ebayStatus(env);
    if (!q.get("saved") && !s.setup && s.connected) { await (q.get("sync") ? sync(env) : syncIfStale(env, 3)); await syncBuys(env, q.get("sync") ? 0 : 3); }
    return json(await state(env));
  }
  if (request.method !== "POST") return json({ error: "not allowed" }, 405);
  const b = (await request.json().catch(() => null)) || {};
  if (!Object.hasOwn(ACTIONS, b.action)) return json({ error: "unknown action" }, 400);
  let more;
  try { more = await ACTIONS[b.action](await ownedDb(env), b, env); } catch (e) { return json({ error: e.message }, 400); }
  return json({ ...(await state(env)), ...more });
}
