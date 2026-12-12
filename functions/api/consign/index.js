// Owner-only consignment tracker.
// GET  /api/consign[?sync=1]  -> friends with totals, their cards, payouts, eBay listings not linked to anyone yet
// POST /api/consign {action, ...} -> changes (see ACTIONS below)
import { isOwner, json } from "../../_lib/auth.js";
import { cdb, cents, newId, newLink, newLogin, ebayStatus, sync, syncIfStale, itemOut, totals, disconnect, split, parseRate, TIERED, TIERS, AGREEMENT_VERSION, sportRules, saveSportRules, RULE_SPORTS } from "../../_lib/consign.js";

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
      ORDER BY e.first_seen DESC LIMIT 500`).bind(Date.now() - 60 * 864e5).all(),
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
      sport: e.sport, bucket: e.hidden ? "nolan" : "checking" })),
    rules: await sportRules(env, DB), ruleSports: RULE_SPORTS.map(({ key, label }) => ({ key, label })),
    ebay: await ebayStatus(env),
    tiers: TIERS,
  };
}

export async function onRequestGet({ request, env }) {
  const bad = await guard(request, env); if (bad) return bad;
  const want = new URL(request.url).searchParams.get("sync");
  const s = await ebayStatus(env);
  let synced = null;
  if (!s.setup && s.connected) synced = want ? await sync(env) : await syncIfStale(env, 3);
  return json({ ...(await state(env)), synced });
}

const str = (v, n) => String(v ?? "").trim().slice(0, n);
const CODE = /^[A-Z0-9]{2,12}$/;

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
    await DB.batch([DB.prepare("DELETE FROM cs_payouts WHERE friend_id = ?").bind(b.id), DB.prepare("DELETE FROM cs_friends WHERE id = ?").bind(b.id)]);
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
        e.item_id, sold ? "sold" : "listed", e.price, sold ? e.sale : null, sold ? e.fees : null, f.rate, sold ? e.sold_at : null, sold ? e.order_id : null, now, now));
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
    if (b.friendId === "nolan") {                    // Move it to Nolan's own cards: rules won't take it back.
      if (it.payout_id) throw new Error("This card is part of a payout. Undo the payout first.");
      const stmts = [DB.prepare("DELETE FROM cs_items WHERE id = ?").bind(it.id)];
      if (it.ebay_id) stmts.push(DB.prepare("UPDATE cs_ebay SET hidden = 1 WHERE item_id = ?").bind(it.ebay_id));
      await DB.batch(stmts);
      return;
    }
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
      sold_at = ?, updated = ? WHERE id = ?`).bind(v.title, v.note, v.list_price, v.status === "sold" ? v.sale : null, v.status === "sold" ? v.fees : null,
      v.rate, v.status, v.friend_id, v.platform, sold_at, Date.now(), it.id).run();
  },
  // Sold on CollX (or anywhere off eBay): "received" is what landed after the platform's fee.
  async soldElsewhere(DB, b) {
    const it = await DB.prepare("SELECT * FROM cs_items WHERE id = ?").bind(b.id).first();
    if (!it) throw new Error("Card not found");
    const got = cents(b.received), sale = cents(b.sale) ?? got;
    if (got == null) throw new Error("Enter what you received after fees");
    await DB.prepare("UPDATE cs_items SET status = 'sold', platform = ?, sale = ?, fees = ?, sold_at = ?, note = NULL, updated = ? WHERE id = ?")
      .bind(["collx", "other", "ebay"].includes(b.platform) ? b.platform : "collx", sale, Math.max(0, sale - got), Date.now(), Date.now(), it.id).run();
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
    const id = newId(), paid_at = b.paidAt ? Date.parse(b.paidAt) || Date.now() : Date.now();
    const stmts = [DB.prepare("INSERT INTO cs_payouts (id, friend_id, amount, paid_at, method, note) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, f.id, amount, paid_at, str(b.method || "Venmo", 30), str(b.note, 200))];
    const items = (await DB.prepare("SELECT * FROM cs_items WHERE friend_id = ? AND status = 'sold' AND payout_id IS NULL ORDER BY sold_at").bind(f.id).all()).results;
    const prev = (await DB.prepare(`SELECT COALESCE(SUM(amount), 0) AS p FROM cs_payouts WHERE friend_id = ?`).bind(f.id).first()).p;
    const covered = (await DB.prepare(`SELECT sale, fees, rate FROM cs_items WHERE friend_id = ? AND status = 'sold' AND payout_id IS NOT NULL`).bind(f.id).all()).results
      .reduce((a, i) => a + split(i).payout, 0);
    let left = prev - covered + amount;                  // credit not yet matched to cards, plus this payment
    for (const it of items) {
      const pay = split(it).payout;
      if (pay > left) break;
      left -= pay;
      stmts.push(DB.prepare("UPDATE cs_items SET payout_id = ?, updated = ? WHERE id = ?").bind(id, Date.now(), it.id));
    }
    await DB.batch(stmts);
  },
  async undoPayout(DB, b) {
    await DB.batch([DB.prepare("UPDATE cs_items SET payout_id = NULL WHERE payout_id = ?").bind(b.id), DB.prepare("DELETE FROM cs_payouts WHERE id = ?").bind(b.id)]);
  },
};

export async function onRequestPost({ request, env }) {
  const bad = await guard(request, env); if (bad) return bad;
  let b = {}; try { b = await request.json(); } catch {}
  if (b.action === "disconnectEbay") { await disconnect(env); return json(await state(env)); }
  const fn = ACTIONS[b.action];
  if (!fn) return json({ error: "unknown action" }, 400);
  try { await fn(await cdb(env), b, env); }
  catch (e) { return json({ error: e.message }, 400); }
  return json(await state(env));
}
