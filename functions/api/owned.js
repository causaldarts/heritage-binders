// The owner's cards (/collection): one record for each, from the first photo to the sale. The page matches sales to cards (site/collection-math.js); this keeps the records.
// GET [?saved=1]  -> { cards, sales, listings, buys, bought, ebay, reader, matcher }   sales and listings are the owner's own, friends' are left out
// POST { action, ... }, see ACTIONS          POST ?photos=<card id>, multipart `photo` and `thumb`: the owner's own photos of a card.
// New cards from photos, and naming them, are in api/cards.
import { isOwner, json, getDoc, putDoc } from "../_lib/auth.js";
import { cdb, cents, newId, sync, syncIfStale, ebayStatus } from "../_lib/consign.js";
import { ownedDb, allCards, saveThumb } from "../_lib/owned.js";
import { canRead } from "../_lib/cardread.js";
import { ebayProblem } from "../_lib/ebay.js";
import { MAIL, syncBuys, buysStatus, lookUp, lookUpLists, copyPhotos, dropPhotos } from "../_lib/buys.js";
import { PHOTO_TYPES, putPhoto, deletePhoto } from "../_lib/photos.js";

const LOOK_BACK = 45 * 864e5;                 // sales this much older than the list are still offered, never taken off by themselves
const str = (v, n) => String(v ?? "").trim().slice(0, n);
const tabIs = (v) => (v === "bowman" || v === "main" ? v : null);      // empty: the page goes by the card's name (tabOf)
const stageIs = (v) => (["list", "listed", "keep"].includes(v) ? v : null);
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
  await cdb(env);
  // A card taken from a listing or a sale that has since been given to a friend isn't the owner's.
  await drop(DB, env, "via IN ('sale', 'listing') AND buy_key IS NULL AND ebay_id IN (SELECT ebay_id FROM cs_items WHERE ebay_id IS NOT NULL)");
  const cards = await allCards(DB);
  const own = cards.filter((c) => !c.soldAt && c.via !== "photo");
  const since = own.reduce((a, c) => Math.min(a, c.added), Infinity) - LOOK_BACK;
  const used = new Set([...cards.map((c) => c.saleKey), ...(await DB.prepare("SELECT key FROM owned_skips").all()).results.map((r) => r.key)]);
  const sales = own.length ? (await saleRows(env, DB, since)).filter((s) => !used.has(s.key)) : [];
  const listings = own.length ? (await DB.prepare(`SELECT e.item_id AS ebayId, e.title, e.price, e.url, e.image, e.hidden > 0 AS settled, l.cat, l.sport, l.qty, COALESCE(l.looked, 0) AS looked, COALESCE(l.done, '') AS done
    FROM cs_ebay e LEFT JOIN cs_items i ON i.ebay_id = e.item_id LEFT JOIN owned_lists l ON l.item = e.item_id
    WHERE i.id IS NULL AND e.state = 'active' LIMIT 3000`).all()).results : [];
  // Purchases still to decide on, and ones refunded after they were added.
  const buys = (await DB.prepare(`SELECT key, platform, item, title, qty, cost, at, cat, pics, looked, done, dead FROM owned_buys b WHERE (done = '' AND dead = 0 AND at >= ?)
    OR (done = 'added' AND dead = 1 AND EXISTS (SELECT 1 FROM owned o WHERE o.buy_key = b.key AND o.sold_at IS NULL)) ORDER BY at DESC LIMIT 300`).bind(Date.now() - 120 * 864e5).all()).results.map((b) => ({ ...b, pics: b.pics ? JSON.parse(b.pics) : [] }));
  const { connected, lastSync, error } = await ebayStatus(env);
  return { cards, sales, listings, buys, bought: await buysStatus(env), ebay: { connected, lastSync, error }, reader: canRead(env), matcher: !ebayProblem(env) };
}

// Statements that mark `n` copies of a card sold. Some of several copies: the rest stay, the sold ones become their own row.
function sell(DB, c, n, s) {
  const now = Date.now(), v = [s.soldAt, s.platform, s.sale, s.net, s.key || null, now];
  if (n >= c.qty) return [DB.prepare("UPDATE owned SET sold_at = ?, platform = ?, sale = ?, net = ?, sale_key = ?, updated = ? WHERE id = ? AND sold_at IS NULL").bind(...v, c.id)];
  return [
    DB.prepare(`INSERT INTO owned (id, title, player, qty, paid, bought_at, value, note, src, who, buy_key, tab, photos, photo_try, via, prices, box, grade, sold_at, platform, sale, net, sale_key, updated, added)
      SELECT ?, title, player, ?, paid, bought_at, value, note, src, who, buy_key, tab, photos, photo_try, via, prices, box, grade, ?, ?, ?, ?, ?, ?, added FROM owned WHERE id = ?`).bind(newId(), n, ...v, c.id),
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
  return { title, player: str(b.player, 80), qty, paid: money(b.paid, "what you paid"), bought: dayOf(b.bought), value: money(b.value, "the market value"), note: str(b.note, 300), box: str(b.box, 60), stage: stageIs(b.stage), tab: tabIs(b.tab), ebay: (/\d{9,15}/.exec(String(b.ebayId || "")) || [])[0] || null };
};

// Deletes cards, and their photos when no other card shows them.
async function drop(DB, env, where, ...args) {
  const gone = (await DB.prepare(`DELETE FROM owned WHERE ${where} RETURNING photos`).bind(...args).all()).results;
  await dropPhotos(env, [...new Set(gone.flatMap((c) => (c.photos ? JSON.parse(c.photos) : [])))]);
}

// Under another name it's another card: the guess is settled, and the old name's prices and grade answer go.
const renamed = (DB, id) => DB.prepare("UPDATE owned SET checked = 1, matches = NULL, prices = NULL, grade = NULL WHERE id = ?").bind(id).run();
const idList = (x) => JSON.stringify((Array.isArray(x) ? x : []).slice(0, 500).map(String));

const ACTIONS = {
  // Where cards are in their life, and where they're kept. A sold card stays sold.
  async stage(DB, b) {
    if (!stageIs(b.stage)) throw new Error("Pick To list, Listed or Keeping.");
    await DB.prepare("UPDATE owned SET stage = ?, updated = ? WHERE sold_at IS NULL AND id IN (SELECT value FROM json_each(?))").bind(b.stage, Date.now(), idList(b.ids)).run();
  },
  // Which tab cards are in, by the owner's hand. It beats the card's name from then on.
  async tab(DB, b) {
    if (!tabIs(b.tab)) throw new Error("Pick Collection or Bowman.");
    await DB.prepare("UPDATE owned SET tab = ?, updated = ? WHERE id IN (SELECT value FROM json_each(?))").bind(b.tab, Date.now(), idList(b.ids)).run();
  },
  // The name on a photographed card: the suggestion agreed with, or another one.
  async name(DB, b) {
    const c = await mine(DB, b.id), title = str(b.title, 200) || c.title;
    if (!title) throw new Error("Name the card.");
    if (title !== c.title) { await DB.prepare("UPDATE owned SET title = ?, updated = ? WHERE id = ?").bind(title, Date.now(), c.id).run(); await renamed(DB, c.id); }
    else await DB.prepare("UPDATE owned SET checked = 1, matches = NULL, updated = ? WHERE id = ?").bind(Date.now(), c.id).run();
  },
  // Photographed cards that turn out to be ones already here: [{ id, to }]. The photos, place and answers move over, the rest stays.
  async join(DB, b) {
    for (const p of (Array.isArray(b.pairs) ? b.pairs : []).slice(0, 200)) {
      const a = await DB.prepare("SELECT * FROM owned WHERE id = ? AND via = 'photo' AND sold_at IS NULL").bind(String(p.id)).first(), c = a && a.id !== p.to && (await DB.prepare("SELECT * FROM owned WHERE id = ? AND sold_at IS NULL").bind(String(p.to)).first());
      if (!c) continue;
      const photos = [...new Set([...JSON.parse(a.photos || "[]"), ...JSON.parse(c.photos || "[]")])];
      await DB.batch([DB.prepare(`UPDATE owned SET photos = ?, box = COALESCE(NULLIF(box, ''), ?), stage = COALESCE(?, stage), prices = COALESCE(prices, ?), grade = COALESCE(grade, ?), ebay_id = COALESCE(ebay_id, ?), paid = COALESCE(paid, ?), value = COALESCE(value, ?), updated = ? WHERE id = ?`)
        .bind(JSON.stringify(photos), a.box, a.stage, a.prices, a.grade, a.ebay_id, a.paid, a.value, Date.now(), c.id), DB.prepare("DELETE FROM owned WHERE id = ?").bind(a.id)]);
    }
  },
  async alone(DB, b) { await DB.prepare("UPDATE owned SET alone = 1 WHERE id IN (SELECT value FROM json_each(?))").bind(idList(b.ids)).run(); },
  // A grade-or-skip answer, from this page or the calculator on /grade, which also sends the numbers it used.
  async graded(DB, b) {
    const c = await mine(DB, b.id), o = b.o && typeof b.o === "object" ? Object.fromEntries(["buy", "raw", "p10", "p9", "p8", "gem", "nine", "tier", "cost", "ship", "fee", "want"].map((k) => [k, str(b.o[k], 12)])) : null;
    if (!["Grade", "Borderline", "Skip"].includes(b.call) || !Number.isFinite(b.edge)) throw new Error("There's no answer to save yet.");
    await DB.prepare("UPDATE owned SET grade = ?, updated = ? WHERE id = ?").bind(JSON.stringify({ call: b.call, edge: Math.round(b.edge * 100) / 100, at: Date.now(), ...(o ? { o } : {}) }), Date.now(), c.id).run();
  },
  // A spreadsheet, already read and compared by the page (whatsNew): cards to add (some already sold), cards the list says
  // sold, newer market values, and unsold cards to delete because they're no longer in it.
  async load(DB, b, env) {
    const now = Date.now(), arr = (x) => (Array.isArray(x) ? x : []).slice(0, 2000), list = arr(b.cards).map((c) => ({ id: newId(), title: str(c.title, 200), player: str(c.player, 80), qty: Math.max(1, Math.min(9999, whole(c.qty) || 1)),
      paid: whole(c.paid), bought: whole(c.boughtAt), value: whole(c.value), note: str(c.note, 300), src: str(c.src, 300), tab: tabIs(c.tab), soldAt: whole(c.soldAt), sale: whole(c.soldAt) ? whole(c.sale) : null })).filter((c) => c.title);
    if (list.length) await DB.prepare(`INSERT INTO owned (id, title, player, qty, paid, bought_at, value, note, src, tab, sold_at, sale, added, updated)
      SELECT value ->> 'id', value ->> 'title', value ->> 'player', value ->> 'qty', value ->> 'paid', value ->> 'bought', value ->> 'value', value ->> 'note', value ->> 'src', value ->> 'tab', value ->> 'soldAt', value ->> 'sale', ?, ? FROM json_each(?)`).bind(now, now, JSON.stringify(list)).run();
    if (arr(b.update).length) await DB.prepare("UPDATE owned SET value = u.v, updated = ? FROM (SELECT value ->> 'id' AS id, value ->> 'value' AS v FROM json_each(?)) u WHERE owned.id = u.id").bind(now, JSON.stringify(arr(b.update).map((u) => ({ id: String(u.id), value: whole(u.value) })))).run();
    // Cards that came in by themselves and are now on the list too: remember which row is which, and fill in what was missing.
    if (arr(b.link).length) await DB.prepare(`UPDATE owned SET src = u.s, paid = COALESCE(paid, u.p), bought_at = COALESCE(bought_at, u.b), value = COALESCE(value, u.v)
      FROM (SELECT value ->> 'id' AS id, value ->> 'src' AS s, value ->> 'paid' AS p, value ->> 'boughtAt' AS b, value ->> 'value' AS v FROM json_each(?)) u WHERE owned.id = u.id`)
      .bind(JSON.stringify(arr(b.link).map((u) => ({ id: String(u.id), src: str(u.src, 300), paid: whole(u.paid), boughtAt: whole(u.boughtAt), value: whole(u.value) })))).run();
    for (const s of arr(b.sell).slice(0, 200)) {
      const c = await DB.prepare("SELECT * FROM owned WHERE id = ? AND sold_at IS NULL").bind(String(s.id)).first();
      if (c) await DB.batch(sell(DB, c, whole(s.qty) || 1, { soldAt: whole(s.soldAt) || now, platform: null, sale: whole(s.sale), net: null }));
    }
    if (arr(b.remove).length) await drop(DB, env, "sold_at IS NULL AND id IN (SELECT value FROM json_each(?))", JSON.stringify(arr(b.remove).map(String)));
  },
  async add(DB, b) {
    const v = fields(b), now = Date.now();
    await DB.prepare("INSERT INTO owned (id, title, player, qty, paid, bought_at, value, note, ebay_id, tab, box, stage, added, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(newId(), v.title, v.player, v.qty, v.paid, v.bought, v.value, v.note, v.ebay, v.tab, v.box, v.stage, now, now).run();
  },
  async edit(DB, b) {
    const c = await mine(DB, b.id), v = fields(b);
    await DB.prepare("UPDATE owned SET title = ?, player = ?, qty = ?, paid = ?, bought_at = ?, value = ?, note = ?, ebay_id = ?, tab = ?, box = ?, stage = ?, updated = ? WHERE id = ?")
      .bind(v.title, v.player, v.qty, v.paid, v.bought, v.value, v.note, v.ebay, v.tab, v.box, v.stage, Date.now(), c.id).run();
    if (v.title !== c.title) await renamed(DB, c.id);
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
  // Sales of cards that were never on the list: { add: [keys] } makes each a sold card. { same: [{ key, ids }] }: the list
  // already has it as sold, so only remember which sale that was.
  async past(DB, b, env) {
    const used = new Set((await DB.prepare("SELECT sale_key AS k FROM owned WHERE sale_key IS NOT NULL UNION SELECT key FROM owned_skips").all()).results.map((r) => r.k));
    const sales = new Map((await saleRows(env, DB, 0)).filter((s) => !used.has(s.key)).map((s) => [s.key, s])), now = Date.now(), stmts = [], list = (x) => (Array.isArray(x) ? x : []).slice(0, 500);
    for (const m of list(b.same)) {
      const s = sales.get(m.key), ids = list(m.ids).map(String); if (!s || !ids.length) continue;
      const alone = ids.length === 1;
      for (const id of ids) stmts.push(DB.prepare("UPDATE owned SET sale_key = ?, platform = COALESCE(platform, ?), sale = COALESCE(sale, ?), net = COALESCE(net, ?), updated = ? WHERE id = ? AND sold_at IS NOT NULL AND sale_key IS NULL")
        .bind(s.key, s.platform, alone ? s.sale : null, alone ? s.net : null, now, id));
    }
    for (const k of list(b.add)) {
      const s = sales.get(k); if (!s) continue;
      const P = s.platform === "collx" ? String(s.title).split(/\s*;\s*/).filter(Boolean) : [s.title || "eBay sale"], net = s.net ?? s.sale, part = (t, i) => Math.round(t * (i + 1) / P.length) - Math.round(t * i / P.length);
      // The id comes from the sale, so two open pages can't record it twice.
      P.forEach((t, i) => stmts.push(DB.prepare(`INSERT OR IGNORE INTO owned (id, title, player, ebay_id, photos, via, sold_at, platform, sale, net, sale_key, added, updated) VALUES (?, ?, '', ?, ?, 'sale', ?, ?, ?, ?, ?, ?, ?)`)
        .bind(s.key + "/" + i, str(t, 200), s.ebayId || null, s.image ? JSON.stringify([s.image]) : null, s.soldAt, s.platform, part(s.sale, i), part(net, i), s.key, now, now)));
    }
    for (let i = 0; i < stmts.length; i += 80) await DB.batch(stmts.slice(i, i + 80));
  },
  // The owner's own eBay listings: { add: [items], same: [{ item, id }] (that card, already here), no: [items] }.
  async list(DB, b, env) {
    await cdb(env);
    const now = Date.now(), list = (x) => (Array.isArray(x) ? x : []).slice(0, 300), stmts = [], done = (v, k) => DB.prepare("UPDATE owned_lists SET done = ? WHERE item = ? AND done = ''").bind(v, k);
    for (const k of list(b.add).map(String)) stmts.push(DB.prepare(`INSERT OR IGNORE INTO owned (id, title, player, qty, ebay_id, photos, via, added, updated)
      SELECT 'list:' || l.item, e.title, l.player, l.qty, l.item, l.pics, 'listing', ?, ? FROM owned_lists l JOIN cs_ebay e ON e.item_id = l.item
      WHERE l.item = ? AND l.done = '' AND NOT EXISTS (SELECT 1 FROM cs_items i WHERE i.ebay_id = l.item)`).bind(now, now, k), done("added", k));
    for (const s of list(b.same)) stmts.push(DB.prepare(`UPDATE owned SET ebay_id = l.item, photos = COALESCE(NULLIF(owned.photos, '[]'), l.pics), updated = ? FROM (SELECT item, pics FROM owned_lists WHERE item = ? AND done = '') l
      WHERE owned.id = ? AND owned.sold_at IS NULL`).bind(now, String(s.item), String(s.id)), done("have", String(s.item)));
    for (const k of list(b.no).map(String)) stmts.push(done("no", k));
    for (let i = 0; i < stmts.length; i += 80) await DB.batch(stmts.slice(i, i + 80));
  },
  // What a sold-price lookup (/api/grade) said, for every copy of the card. `value`: the price for the card as it is, raw or graded.
  async price(DB, b) {
    const c = await mine(DB, b.id), r = b.r || {}, num = (v) => (Number.isFinite(v) && v >= 0 ? v : null), by = (o) => Object.fromEntries(["raw", "psa10", "psa9", "psa8"].map((k) => [k, num(o?.[k])]));
    const p = { at: Date.now(), source: str(r.source, 20), prices: by(r.prices), counts: by(r.counts), pop: r.pop ? { total: num(r.pop.total), gemRate: num(r.pop.gemRate), nineRate: num(r.pop.nineRate) } : null,
      card: r.card ? { id: str(r.card.id, 20), name: str(r.card.name, 120), set: str(r.card.set, 120), url: /^https:\/\//.test(r.card.url || "") ? str(r.card.url, 300) : "" } : null };
    await DB.prepare("UPDATE owned SET prices = ?, value = COALESCE(?, value), updated = ? WHERE sold_at IS NULL AND title = ?").bind(JSON.stringify(p), whole(b.value), p.at, c.title).run();
  },
  async unphoto(DB, b, env) {
    const c = await mine(DB, b.id), url = String(b.url);
    await DB.prepare("UPDATE owned SET photos = ?, updated = ? WHERE id = ?").bind(JSON.stringify(JSON.parse(c.photos || "[]").filter((u) => u !== url)), Date.now(), c.id).run();
    await dropPhotos(env, [url]);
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
  // Its sale mustn't bring a deleted card back.
  async remove(DB, b, env) {
    await DB.prepare("INSERT OR IGNORE INTO owned_skips (key) SELECT sale_key FROM owned WHERE id = ? AND sale_key IS NOT NULL").bind(String(b.id)).run();
    await drop(DB, env, "id = ?", String(b.id));
  },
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
  async lists(DB, b, env) { await lookUpLists(env); },
  async photos(DB, b, env) { await copyPhotos(env); },
  // The key inside the Gmail script that sends CollX purchases. `fresh` makes a new one, so an old script stops working.
  async mailKey(DB, b, env) {
    let d = await getDoc(env, MAIL);
    if (!d?.key || b.fresh) await putDoc(env, MAIL, (d = { key: newId(24) }));
    return { mailKey: d.key };
  },
};

// The owner's own photos go in front of the listing's.
const MOST = 10;
async function addPhotos(request, env, id) {
  const DB = await ownedDb(env), f = await request.formData().catch(() => null), L = f ? f.getAll("photo") : [], T = f ? f.getAll("thumb") : [];
  await mine(DB, id);
  if (!L.length || L.length > 4 || L.some((p) => typeof p !== "object" || !PHOTO_TYPES.includes(p.type) || !p.size || p.size > 4 * 1024 * 1024)) throw new Error("Each photo has to be a picture under 4 MB.");
  const saved = [];
  try {
    for (const p of L) saved.push(await putPhoto(env, await p.arrayBuffer(), p.type));
  } catch {
    await Promise.allSettled(saved.map((p) => deletePhoto(env, p)));
    throw new Error("Cloudflare didn't store that photo. If this keeps happening, today's free uploads or the free space may be used up.");
  }
  // A listing photo may be getting copied at the same moment: only write over what was read.
  for (let i = 0; i < 4; i++) {
    const c = await DB.prepare("SELECT photos FROM owned WHERE id = ?").bind(id).first(), was = JSON.parse(c?.photos || "[]");
    if (!c || was.length + saved.length > MOST) break;
    const ok = await DB.prepare("UPDATE owned SET photos = ?, updated = ? WHERE id = ? AND photos IS ? RETURNING id").bind(JSON.stringify([...saved.map((p) => "/_blob/" + p), ...was]), Date.now(), id, c.photos).first();
    if (ok) { for (const [n, p] of saved.entries()) await saveThumb(env, p, T[n]); return; }
  }
  await Promise.allSettled(saved.map((p) => deletePhoto(env, p)));
  throw new Error(`A card can have up to ${MOST} photos. Remove one first.`);
}

export async function onRequest({ request, env }) {
  if (!env.DB) return json({ error: "Site setup is missing: DB (D1 database binding)" }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  if (request.method === "GET") {
    const q = new URL(request.url).searchParams, s = await ebayStatus(env);
    if (!q.get("saved") && !s.setup && s.connected) { await (q.get("sync") ? sync(env) : syncIfStale(env, 3)); await syncBuys(env, q.get("sync") ? 0 : 3); }
    return json(await state(env));
  }
  if (request.method !== "POST") return json({ error: "not allowed" }, 405);
  const to = new URL(request.url).searchParams.get("photos");
  if (to) { try { await addPhotos(request, env, to); } catch (e) { return json({ error: e.message }, 400); } return json(await state(env)); }
  const b = (await request.json().catch(() => null)) || {};
  if (!Object.hasOwn(ACTIONS, b.action)) return json({ error: "unknown action" }, 400);
  let more;
  try { more = await ACTIONS[b.action](await ownedDb(env), b, env); } catch (e) { return json({ error: e.message }, 400); }
  return json({ ...(await state(env)), ...more });
}
