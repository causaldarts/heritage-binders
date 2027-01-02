// Owner-only consignment tracker.
// GET  /api/consign[?sync=1 | ?saved=1]  -> friends with totals, their cards, payouts, eBay listings not linked to anyone yet
// POST /api/consign {action, ...} -> changes (see ACTIONS below)
import { isOwner, json, getDoc, putDoc } from "../../_lib/auth.js";
import { lotSplit, cdb, cents, newId, newLink, newLogin, ebayStatus, sync, syncIfStale, itemOut, totals, disconnect, split, parseRate, TIERED, TIERS, AGREEMENT_VERSION, sportRules, saveSportRules, RULE_SPORTS, importYear, importStatus, TRACKER_FROM, TIERS_FROM } from "../../_lib/consign.js";
import { saveOwnCollx } from "../../_lib/owned.js";

async function guard(request, env) {
  if (!env.DB) return json({ error: "Site setup is missing: DB (D1 database binding)" }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  return null;
}

async function state(env) {
  const DB = await cdb(env);
  // Friends added before sign-in codes existed get one now.
  const noLogin = (await DB.prepare("SELECT id FROM cs_friends WHERE login IS NULL").all()).results;
  for (const f of noLogin) await DB.prepare("UPDATE cs_friends SET login = ? WHERE id = ?").bind(newLogin(), f.id).run();
  const [friends, items, payouts, inbox, agreements] = await Promise.all([
    DB.prepare("SELECT * FROM cs_friends ORDER BY name COLLATE NOCASE").all(),
    DB.prepare("SELECT * FROM cs_items ORDER BY COALESCE(sold_at, added) DESC").all(),
    DB.prepare("SELECT * FROM cs_payouts ORDER BY paid_at DESC").all(),
    DB.prepare(`SELECT e.* FROM cs_ebay e LEFT JOIN cs_items i ON i.ebay_id = e.item_id
      WHERE i.id IS NULL AND (e.state = 'active' OR (e.state = 'sold' AND e.sold_at > ?))
      ORDER BY e.state = 'active' DESC, COALESCE(e.sold_at, e.first_seen) DESC LIMIT 1500`).bind(Math.min(Date.now() - 60 * 864e5, Date.UTC(new Date().getUTCFullYear(), 0, 1, 6))).all(),
    DB.prepare("SELECT friend_id, version, name, accepted_at, terms FROM cs_agreements ORDER BY accepted_at DESC").all(),
  ]);
  const I = items.results, P = payouts.results;
  const lastAgreement = new Map();
  for (const a of agreements.results) if (!lastAgreement.has(a.friend_id)) lastAgreement.set(a.friend_id, a);
  return {
    friends: friends.results.map((f) => ({
      id: f.id, name: f.name, code: f.code, link: f.link, login: f.login, rate: f.rate, venmo: f.venmo || "",
      agreement: lastAgreement.has(f.id) ? (({ version, name, accepted_at, terms }) => ({ version, name, at: accepted_at, terms,
        current: version === AGREEMENT_VERSION }))(lastAgreement.get(f.id)) : null,
      totals: totals(I.filter((i) => i.friend_id === f.id), P.filter((p) => p.friend_id === f.id)),
    })),
    items: I.map((i) => itemOut(i, false)),
    payouts: P.map((p) => ({ id: p.id, friendId: p.friend_id, amount: p.amount, paidAt: p.paid_at, method: p.method || "", note: p.note || "" })),
    inbox: inbox.results.map((e) => ({ ebayId: e.item_id, title: e.title, image: e.image || "", url: e.url || "https://www.ebay.com/itm/" + e.item_id,
      price: e.price, sku: e.sku || "", state: e.state, sale: e.sale, fees: e.fees, soldAt: e.sold_at,
      sport: e.sport, bucket: e.hidden ? "mine" : "checking" })),
    rules: await sportRules(env, DB), ruleSports: RULE_SPORTS.map(({ key, label }) => ({ key, label })),
    ebay: await ebayStatus(env),
    imported: await importStatus(env, new Date(Date.now() - 6 * 36e5).getUTCFullYear()),
    // The whole-year pull, for this year and last (early in a year, last year's sales still need pulling).
    importedYears: await (async () => { const y = new Date(Date.now() - 6 * 36e5).getUTCFullYear(), o = {};
      for (const k of [y, y - 1]) o[k] = await importStatus(env, k); return o; })(),
    // The owner's own eBay sales (not consigned), by year: after fees, before what the cards cost.
    ownSales: (await DB.prepare(`SELECT e.title, e.sale, e.fees, e.ship_paid, e.sold_at FROM cs_ebay e LEFT JOIN cs_items i ON i.ebay_id = e.item_id
      WHERE i.id IS NULL AND e.state = 'sold' AND e.sale IS NOT NULL AND e.sold_at IS NOT NULL ORDER BY e.sold_at`).all()).results.reduce((o, e) => {
      const y = new Date(e.sold_at - 6 * 36e5).getUTCFullYear(), t = o[y] || (o[y] = { n: 0, sale: 0, fees: 0, ship: 0, rows: [] });
      t.n++; t.sale += e.sale; t.fees += e.fees || 0; t.ship += e.ship_paid || 0;
      t.rows.push({ title: e.title || "", sale: e.sale, fees: e.fees || 0, ship: e.ship_paid ?? null, soldAt: e.sold_at }); return o; }, {}),
    collxDone: [...new Set([...I.filter((i) => /^collx:/.test(i.order_id || "")).map((i) => i.order_id.slice(6).split("#")[0]),
      ...(((await getDoc(env, COLLX_MINE)) || {}).orders || [])])],
    trackerFrom: TRACKER_FROM,
    tiers: TIERS,
  };
}

export async function onRequestGet({ request, env }) {
  const bad = await guard(request, env); if (bad) return bad;
  const q = new URL(request.url).searchParams, want = q.get("sync");
  // ?saved=1: what's already recorded, without waiting on eBay. The page shows this first, then asks again.
  if (q.get("saved")) return json({ ...(await state(env)), synced: null });
  const s = await ebayStatus(env);
  let synced = null;
  if (!s.setup && s.connected) synced = want ? await sync(env) : await syncIfStale(env, 3);
  return json({ ...(await state(env)), synced });
}

const str = (v, n) => String(v ?? "").trim().slice(0, n);
// CollX orders from its sales export that the owner sorted as their own (friends' ones live on as cards, order_id "collx:<order>").
const COLLX_MINE = "consign/collx-mine";
// A date from a form ("2026-05-14") as noon Central time that day; blank or bad means now.
const dateOf = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || "")); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], 18) : Date.now(); };
const CODE = /^[A-Z0-9]{2,12}$/;

// An id made by the page for one form, so a repeat of the same save is recognised.
const onceId = (v) => (/^[0-9a-f-]{32,36}$/.test(String(v || "")) ? String(v) : "");

const ACTIONS = {
  async addFriend(DB, b) {
    const name = str(b.name, 60), code = str(b.code || name.split(/\s+/)[0], 12).toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!name) throw new Error("Give your friend a name");
    if (!CODE.test(code)) throw new Error("The code needs 2 to 12 letters or numbers");
    if (await DB.prepare("SELECT 1 FROM cs_friends WHERE code = ?").bind(code).first()) throw new Error("Code " + code + " is already used");
    const rate = parseRate(b.rate, TIERED);
    await DB.prepare("INSERT INTO cs_friends (id, name, code, link, login, rate, venmo, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(newId(), name, code, newLink(), newLogin(), rate, str(b.venmo, 60), Date.now()).run();
  },
  async updateFriend(DB, b) {
    const f = await DB.prepare("SELECT * FROM cs_friends WHERE id = ?").bind(b.id).first();
    if (!f) throw new Error("Friend not found");
    const code = b.code != null ? str(b.code, 12).toUpperCase() : f.code;
    if (!CODE.test(code)) throw new Error("The code needs 2 to 12 letters or numbers");
    if (code !== f.code && await DB.prepare("SELECT 1 FROM cs_friends WHERE code = ?").bind(code).first()) throw new Error("Code " + code + " is already used");
    const rate = parseRate(b.rate, f.rate);
    await DB.prepare("UPDATE cs_friends SET name = ?, code = ?, rate = ?, venmo = ? WHERE id = ?")
      .bind(str(b.name ?? f.name, 60) || f.name, code, rate, b.venmo != null ? str(b.venmo, 60) : f.venmo, f.id).run();
    // A new rate applies to cards that haven't sold yet; sold ones keep the rate they sold under.
    if (rate !== f.rate) await DB.prepare("UPDATE cs_items SET rate = ? WHERE friend_id = ? AND status != 'sold'").bind(rate, f.id).run();
  },
  async resetLink(DB, b) { await DB.prepare("UPDATE cs_friends SET link = ? WHERE id = ?").bind(newLink(), b.id).run(); },
  // New sign-in code: the old code stops working and that friend is signed out everywhere.
  async resetLogin(DB, b) { await DB.prepare("UPDATE cs_friends SET login = ? WHERE id = ?").bind(newLogin(), b.id).run(); },
  async deleteFriend(DB, b) {
    const n = await DB.prepare("SELECT COUNT(*) AS n FROM cs_items WHERE friend_id = ?").bind(b.id).first();
    if (n.n) throw new Error("Remove or move their cards first");
    // Payments are tax records (the Taxes tab and CSV read them), so a friend who has been paid stays.
    const p = await DB.prepare("SELECT COUNT(*) AS n FROM cs_payouts WHERE friend_id = ?").bind(b.id).first();
    if (p.n) throw new Error("You've paid this friend before. Their payments are part of your tax records, so they can't be deleted.");
    await DB.prepare("DELETE FROM cs_friends WHERE id = ?").bind(b.id).run();
  },
  // Link eBay listings (from the "not linked" list) to a friend.
  async assign(DB, b) {
    const f = await DB.prepare("SELECT * FROM cs_friends WHERE id = ?").bind(b.friendId).first();
    if (!f) throw new Error("Pick a friend");
    const now = Date.now(), stmts = [];
    for (const id of (b.ebayIds || []).slice(0, 200)) {
      const e = await DB.prepare("SELECT * FROM cs_ebay WHERE item_id = ?").bind(String(id)).first();
      if (!e || await DB.prepare("SELECT 1 FROM cs_items WHERE ebay_id = ?").bind(e.item_id).first()) continue;
      const sold = e.state === "sold";
      stmts.push(DB.prepare(`INSERT INTO cs_items (id, friend_id, title, image, url, platform, ebay_id, status, list_price, sale, fees, rate, sold_at, order_id, added, updated)
        VALUES (?, ?, ?, ?, ?, 'ebay', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(newId(), f.id, e.title, e.image, e.url || "https://www.ebay.com/itm/" + e.item_id,
        e.item_id, sold ? "sold" : "listed", e.price, sold ? e.sale : null, sold ? e.fees : null, sold && e.sold_at < TIERS_FROM && f.rate < 0 ? 20 : f.rate, sold ? e.sold_at : null, sold ? e.order_id : null, now, now));
    }
    if (stmts.length) await DB.batch(stmts);
  },
  async setRules(DB, b, env) { await saveSportRules(env, DB, b.rules || {}); },
  async hide(DB, b) {
    const ids = (b.ebayIds || []).slice(0, 500).map(String);
    if (ids.length) await DB.batch(ids.map((id) => DB.prepare("UPDATE cs_ebay SET hidden = 1 WHERE item_id = ?").bind(id)));
  },
  // Cards handed over but not listed yet (or for CollX): one title per line.
  async addCards(DB, b) {
    const f = await DB.prepare("SELECT * FROM cs_friends WHERE id = ?").bind(b.friendId).first();
    if (!f) throw new Error("Pick a friend");
    const platform = ["ebay", "collx", "other"].includes(b.platform) ? b.platform : "ebay";
    const titles = String(b.titles || "").split(/\r?\n/).map((t) => t.trim()).filter(Boolean).slice(0, 200);
    if (!titles.length) throw new Error("Add at least one card");
    const now = Date.now();
    await DB.batch(titles.map((t, i) => DB.prepare(`INSERT INTO cs_items (id, friend_id, title, platform, status, list_price, rate, added, updated)
      VALUES (?, ?, ?, ?, 'holding', ?, ?, ?, ?)`).bind(newId(), f.id, t.slice(0, 200), platform, cents(b.listPrice), f.rate, now - i, now)));
  },
  async updateItem(DB, b) {
    const it = await DB.prepare("SELECT * FROM cs_items WHERE id = ?").bind(b.id).first();
    if (!it) throw new Error("Card not found");
    if (b.friendId === "mine") {                    // Move it to the owner's own cards: rules won't take it back.
      if (it.payout_id) throw new Error("This card is part of a payout. Undo the payout first.");
      const stmts = [DB.prepare("DELETE FROM cs_items WHERE id = ?").bind(it.id)];
      if (it.ebay_id) stmts.push(DB.prepare("UPDATE cs_ebay SET hidden = 1 WHERE item_id = ?").bind(it.ebay_id));
      await DB.batch(stmts);
      return;
    }
    // Shipping stays out of the friend's split, so it can change even after a payout.
    const shipNum = (v, old) => v === undefined ? old ?? null : String(v).trim() === "" ? null : Math.max(0, cents(v) || 0);
    const ship_paid = shipNum(b.shipPaid, it.ship_paid), ship_label = shipNum(b.shipLabel, it.ship_label);
    const cut_fixed = b.cutFixed !== undefined ? (String(b.cutFixed).trim() === "" ? null : cents(b.cutFixed)) : it.cut_fixed ?? null;
    if (it.payout_id && cut_fixed !== (it.cut_fixed ?? null)) throw new Error("This card is already paid out. Undo that payout first to change your cut.");
    if (it.payout_id && (b.sale !== undefined || b.fees !== undefined)) throw new Error("This card is already paid out. Undo that payout first to change its numbers.");
    const v = {
      title: b.title !== undefined ? str(b.title, 200) || it.title : it.title,
      note: b.note !== undefined ? str(b.note, 300) : it.note,
      list_price: b.listPrice !== undefined ? cents(b.listPrice) : it.list_price,
      sale: b.sale !== undefined ? cents(b.sale) : it.sale,
      fees: b.fees !== undefined ? cents(b.fees) || 0 : it.fees,
      rate: parseRate(b.rate, it.rate),
      status: ["holding", "listed", "sold", "returned"].includes(b.status) ? b.status : it.status,
      friend_id: b.friendId || it.friend_id,
      platform: ["ebay", "collx", "other"].includes(b.platform) ? b.platform : it.platform,
    };
    if (v.status === "sold" && v.sale == null) throw new Error("Enter what it sold for");
    const sold_at = v.status === "sold" ? (b.soldAt ? Date.parse(b.soldAt) || it.sold_at || Date.now() : it.sold_at || Date.now()) : null;
    await DB.prepare(`UPDATE cs_items SET title = ?, note = ?, list_price = ?, sale = ?, fees = ?, rate = ?, status = ?, friend_id = ?, platform = ?,
      sold_at = ?, cut_fixed = ?, ship_paid = ?, ship_label = ?, updated = ? WHERE id = ?`).bind(v.title, v.note, v.list_price, v.status === "sold" ? v.sale : null, v.status === "sold" ? v.fees : null,
      v.rate, v.status, v.friend_id, v.platform, sold_at, cut_fixed, v.status === "sold" ? ship_paid : null, v.status === "sold" ? ship_label : null, Date.now(), it.id).run();
    // A card taken out of its lot (unsold again, or its numbers changed) goes back to its own cut.
    if (it.lot_id && (v.status !== "sold" || v.sale !== it.sale || v.fees !== it.fees || v.rate !== it.rate || cut_fixed !== (it.cut_fixed ?? null)))
      await DB.prepare("UPDATE cs_items SET lot_id = NULL, lot_size = NULL, lot_sale = NULL, lot_cut = NULL, lot_pct = NULL WHERE id = ?").bind(it.id).run();
  },
  // Several of one friend's cards sold together (a CollX lot): one price, one cut on the total.
  async sellLot(DB, b) {
    const ids = [...new Set((b.ids || []).map(String))].slice(0, 100);
    if (ids.length < 2) throw new Error("Pick at least two cards for a lot");
    const cards = (await DB.prepare(`SELECT * FROM cs_items WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results;
    if (cards.length !== ids.length) throw new Error("Some of those cards are gone. Reload and try again.");
    if (new Set(cards.map((c) => c.friend_id)).size > 1) throw new Error("A lot has to be one friend's cards");
    if (cards.some((c) => c.status === "sold" || c.payout_id)) throw new Error("One of those cards is already sold");
    const got = cents(b.received), sale = cents(b.sale) ?? got;
    if (got == null || !sale) throw new Error("Enter what the lot sold for and what you received");
    const f = await DB.prepare("SELECT * FROM cs_friends WHERE id = ?").bind(cards[0].friend_id).first();
    const rate = cards.every((c) => c.rate === cards[0].rate) ? cards[0].rate : f.rate;
    const fees = Math.max(0, sale - got), when = dateOf(b.soldAt), s = lotSplit(cards, sale, fees, rate, when), lot = newId(), now = Date.now();
    const platform = ["collx", "other", "ebay"].includes(b.platform) ? b.platform : "collx";
    await DB.batch(s.parts.map((p) => DB.prepare(`UPDATE cs_items SET status = 'sold', platform = ?, sale = ?, fees = ?, rate = ?, sold_at = ?,
      lot_id = ?, lot_size = ?, lot_sale = ?, lot_cut = ?, lot_pct = ?, cut_fixed = NULL, note = NULL, updated = ? WHERE id = ?`)
      .bind(platform, p.sale, p.fees, rate, when, lot, cards.length, sale, p.cut, s.pct, now, p.id)));
  },
  // Sold on CollX (or anywhere off eBay): "received" is what landed after the platform's fee.
  async soldElsewhere(DB, b) {
    const it = await DB.prepare("SELECT * FROM cs_items WHERE id = ?").bind(b.id).first();
    if (!it) throw new Error("Card not found");
    const got = cents(b.received), sale = cents(b.sale) ?? got;
    if (got == null) throw new Error("Enter what you received after fees");
    await DB.prepare("UPDATE cs_items SET status = 'sold', platform = ?, sale = ?, fees = ?, sold_at = ?, note = NULL, updated = ? WHERE id = ?")
      .bind(["collx", "other", "ebay"].includes(b.platform) ? b.platform : "collx", sale, Math.max(0, sale - got), dateOf(b.soldAt), Date.now(), it.id).run();
  },
  // A sale that never had a card on the list, like a CollX sale from earlier in the year.
  async addSale(DB, b) {
    const f = await DB.prepare("SELECT * FROM cs_friends WHERE id = ?").bind(b.friendId).first();
    if (!f) throw new Error("Pick a friend");
    const title = str(b.title, 200), got = cents(b.received), sale = cents(b.sale) ?? got;
    if (!title) throw new Error("Name the card");
    if (got == null) throw new Error("Enter what you received after fees");
    const when = dateOf(b.soldAt), now = Date.now();
    await DB.prepare(`INSERT OR IGNORE INTO cs_items (id, friend_id, title, platform, status, sale, fees, rate, sold_at, added, updated)
      VALUES (?, ?, ?, ?, 'sold', ?, ?, ?, ?, ?, ?)`).bind(onceId(b.once) || newId(), f.id, title, ["collx", "other", "ebay"].includes(b.platform) ? b.platform : "collx",
      sale, Math.max(0, sale - got), when < TIERS_FROM && f.rate < 0 ? 20 : f.rate, when, now, now).run();
  },
  // Sorted rows from CollX's sales export: each goes to a friend as a sold card, or is marked as the owner's own.
  // An order can be split into several rows (cards for different friends); each row has its own amounts.
  async addCollxSales(DB, b, env) {
    const rows = (Array.isArray(b.sales) ? b.sales : []).slice(0, 300);
    if (!rows.length) throw new Error("Nothing to save");
    const friends = new Map((await DB.prepare("SELECT * FROM cs_friends").all()).results.map((f) => [f.id, f]));
    const mine = (await getDoc(env, COLLX_MINE)) || { orders: [] };
    const now = Date.now(), stmts = [], seen = {}, own = [];
    for (const r of rows) {
      const order = str(r.order, 40).replace(/[^\w-]/g, "");
      if (!order) continue;
      if (r.friendId === "mine") { if (!mine.orders.includes(order)) mine.orders.push(order); own.push({ ...r, order }); continue; }
      const f = friends.get(r.friendId);
      if (!f) throw new Error("Pick who each CollX order belongs to");
      const got = cents(r.received), sale = cents(r.sale) ?? got;
      if (got == null) throw new Error("Each row needs what you received");
      const n = (seen[order] = (seen[order] || 0) + 1), when = dateOf(r.soldAt);
      stmts.push(DB.prepare("DELETE FROM cs_items WHERE order_id = ? AND payout_id IS NULL").bind("collx:" + order + "#" + n));
      stmts.push(DB.prepare(`INSERT INTO cs_items (id, friend_id, title, platform, status, sale, fees, rate, sold_at, order_id, added, updated)
        VALUES (?, ?, ?, 'collx', 'sold', ?, ?, ?, ?, ?, ?, ?)`).bind(newId(), f.id, str(r.title, 200) || "CollX order " + order,
        sale, Math.max(0, sale - got), when < TIERS_FROM && f.rate < 0 ? 20 : f.rate, when, "collx:" + order + "#" + n, now, now));
    }
    if (stmts.length) await DB.batch(stmts);
    await putDoc(env, COLLX_MINE, mine);
    // The owner's own sales with a card name come off /collection.
    await saveOwnCollx(env, own.map((r) => ({ order: r.order, title: str(r.title, 400), sale: cents(r.sale) ?? cents(r.received), net: cents(r.received), soldAt: dateOf(r.soldAt) })));
  },
  // Sales from before the tracker that the owner already paid outside it: one payment record that covers exactly those cards.
  async paidBefore(DB, b) {
    const f = await DB.prepare("SELECT * FROM cs_friends WHERE id = ?").bind(b.friendId).first();
    if (!f) throw new Error("Friend not found");
    const items = (await DB.prepare("SELECT * FROM cs_items WHERE friend_id = ? AND status = 'sold' AND payout_id IS NULL AND sold_at < ?")
      .bind(f.id, TRACKER_FROM).all()).results;
    if (!items.length) throw new Error("No unpaid sales from before the tracker");
    const id = newId(), amount = items.reduce((a, i) => a + split(i).payout, 0), last = Math.max(...items.map((i) => i.sold_at));
    await DB.batch([DB.prepare("INSERT INTO cs_payouts (id, friend_id, amount, paid_at, method, note) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, f.id, amount, last, "Other", `Paid before the tracker (${items.length} card${items.length === 1 ? "" : "s"})`),
      ...items.map((i) => DB.prepare("UPDATE cs_items SET payout_id = ?, updated = ? WHERE id = ?").bind(id, Date.now(), i.id))]);
  },
  async removeItem(DB, b) {
    const it = await DB.prepare("SELECT * FROM cs_items WHERE id = ?").bind(b.id).first();
    if (it?.payout_id) throw new Error("This card is part of a payout. Undo the payout first.");
    await DB.prepare("DELETE FROM cs_items WHERE id = ?").bind(b.id).run();
  },
  // Record a Venmo payment. It covers the friend's sold, unpaid cards, oldest sale first, as far as the amount goes.
  async markPaid(DB, b) {
    const amount = cents(b.amount);
    if (!amount || amount <= 0) throw new Error("Enter the amount you sent");
    const f = await DB.prepare("SELECT * FROM cs_friends WHERE id = ?").bind(b.friendId).first();
    if (!f) throw new Error("Friend not found");
    // The page gives each payment one id, so sending it again (a reply lost on a bad connection) records it once.
    const id = onceId(b.once) || newId();
    const same = async () => {
      const was = await DB.prepare("SELECT friend_id, amount FROM cs_payouts WHERE id = ?").bind(id).first();
      if (was && (was.friend_id !== f.id || was.amount !== amount)) throw new Error("A payment of $" + (was.amount / 100).toFixed(2) + " was already recorded from this form. Close it and check Payments.");
      return !!was;
    };
    if (await same()) return;
    const paid_at = b.paidAt ? Date.parse(b.paidAt) || Date.now() : Date.now();
    const stmts = [DB.prepare("INSERT INTO cs_payouts (id, friend_id, amount, paid_at, method, note) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, f.id, amount, paid_at, str(b.method || "Venmo", 30), str(b.note, 200))];
    const items = (await DB.prepare("SELECT * FROM cs_items WHERE friend_id = ? AND status = 'sold' AND payout_id IS NULL ORDER BY sold_at").bind(f.id).all()).results;
    const prev = (await DB.prepare(`SELECT COALESCE(SUM(amount), 0) AS p FROM cs_payouts WHERE friend_id = ?`).bind(f.id).first()).p;
    const covered = (await DB.prepare(`SELECT * FROM cs_items WHERE friend_id = ? AND status = 'sold' AND payout_id IS NOT NULL`).bind(f.id).all()).results
      .reduce((a, i) => a + split(i).payout, 0);
    let left = prev - covered + amount;                  // credit not yet matched to cards, plus this payment
    for (const it of items) {
      const pay = split(it).payout;
      if (pay > left) break;
      left -= pay;
      stmts.push(DB.prepare("UPDATE cs_items SET payout_id = ?, updated = ? WHERE id = ?").bind(id, Date.now(), it.id));
    }
    try { await DB.batch(stmts); } catch (e) { if (!(await same())) throw e; }   // both copies arrived at once: the other one got in
  },
  async undoPayout(DB, b) {
    await DB.batch([DB.prepare("UPDATE cs_items SET payout_id = NULL, old_split = NULL WHERE payout_id = ?").bind(b.id), DB.prepare("DELETE FROM cs_payouts WHERE id = ?").bind(b.id)]);
  },
};

export async function onRequestPost({ request, env }) {
  const bad = await guard(request, env); if (bad) return bad;
  let b = {}; try { b = await request.json(); } catch {}
  if (b.action === "disconnectEbay") { await disconnect(env); return json(await state(env)); }
  // One slice of the whole-year eBay import; the page calls again until done, then reloads.
  if (b.action === "importYear") {
    const now = new Date(Date.now() - 6 * 36e5).getUTCFullYear(), y = +b.year || now;
    if (!Number.isInteger(y) || y < now - 1 || y > now) return json({ error: "Only this year or last year can be pulled" }, 400);
    try { return json(await importYear(env, y, { restart: !!b.restart })); }
    catch (e) { return json({ error: e.message }, 400); }
  }
  const fn = ACTIONS[b.action];
  if (!fn) return json({ error: "unknown action" }, 400);
  try { await fn(await cdb(env), b, env); }
  catch (e) { return json({ error: e.message }, 400); }
  return json(await state(env));
}
