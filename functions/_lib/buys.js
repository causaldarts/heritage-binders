// Cards the owner buys, on their way into /collection. Money is in whole cents.
//   eBay:  the account's own purchases (Trading API GetOrders as the buyer), with the eBay sign-in /consign already uses.
//   CollX: it has no connection for apps, so a small script in the owner's Gmail sends its order confirmations to /api/buys.
// owned_buys keeps every purchase seen. done: '' = not decided yet, added = in the collection, have = it was already there,
// no = left out, kept = refunded but still here. The page decides which is which (matchBuys in site/collection-math.js).
import { getDoc, putDoc } from "./auth.js";
import { cdb, userToken, cents, unxml } from "./consign.js";
import { ownedDb, saveThumb } from "./owned.js";
import { PHOTO_TYPES, putPhoto, deletePhoto } from "./photos.js";
import { signInMode } from "./consign.js";
import { compareBought, either, newBought, pairUp } from "./ebaynew.js";
import { browseListing, warmUp } from "./listing.js";

const KEY = "owned/buys", DAY = 864e5, MAX_PICS = 4;
export const MAIL = "owned/mail";

// ---------- money ----------
// A total shared over lines by price, exact to the cent.
export function share(total, weights) {
  const sum = weights.reduce((a, x) => a + x, 0), w = sum ? weights : weights.map(() => 1), all = sum || w.length;
  let run = 0;
  return w.map((x) => { const from = Math.round(total * run / all); run += x; return Math.round(total * run / all) - from; });
}

// ---------- eBay ----------
const el = (xml, t) => { const m = new RegExp("<" + t + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + t + ">").exec(xml); return m ? m[1] : ""; };
const els = (xml, t) => [...xml.matchAll(new RegExp("<" + t + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + t + ">", "g"))].map((m) => m[1]);
const text = (xml, t) => unxml(el(xml, t)).trim();
const money = (xml, t) => cents(el(xml, t)) || 0;
async function trading(token, call, body) {
  const r = await fetch("https://api.ebay.com/ws/api.dll", {
    method: "POST", body: `<?xml version="1.0" encoding="utf-8"?><${call}Request xmlns="urn:ebay:apis:eBLBaseComponents">${body}</${call}Request>`,
    headers: { "content-type": "text/xml", "X-EBAY-API-SITEID": "0", "X-EBAY-API-COMPATIBILITY-LEVEL": "1349", "X-EBAY-API-CALL-NAME": call, "X-EBAY-API-IAF-TOKEN": token },
  });
  const xml = await r.text();
  if (!r.ok || /<Ack>Failure<\/Ack>/.test(xml)) throw new Error("eBay purchases: " + (text(xml, "LongMessage") || "HTTP " + r.status));
  return xml;
}
// One page of GetOrders -> purchases. `cost` is a line's part of everything paid: price, shipping and tax.
export function readOrders(xml) {
  const out = [];
  for (const o of els(el(xml, "OrderArray"), "Order")) {
    const top = o.replace(/<TransactionArray>[\s\S]*<\/TransactionArray>/, "");
    const lines = els(el(o, "TransactionArray"), "Transaction").map((t) => {
      const item = el(t, "Item"), qty = Math.max(1, +el(t, "QuantityPurchased") || 1);
      return { item: text(item, "ItemID"), title: text(item, "Title"), qty, price: money(t, "TransactionPrice") * qty,
        id: text(t, "OrderLineItemID") || text(item, "ItemID") + "-" + text(t, "TransactionID"),
        tax: money(el(t, "eBayCollectAndRemitTaxes"), "TotalTaxAmount") || money(el(t, "Taxes"), "TotalTaxAmount") };
    }).filter((l) => l.item);
    const cancelled = /^cancel/i.test(text(top, "OrderStatus")) || /^(CancelComplete|CancelClosedWithRefund)/i.test(text(top, "CancelStatus"));
    if (!lines.length || (!text(top, "PaidTime") && !cancelled)) continue;             // won, not paid for yet
    const sub = lines.reduce((a, l) => a + l.price, 0), tax = lines.reduce((a, l) => a + l.tax, 0);
    const plain = sub + money(el(top, "ShippingServiceSelected"), "ShippingServiceCost") + money(top, "AdjustmentAmount");
    // eBay's Total can leave out the sales tax eBay itself collects.
    const total = money(top, "Total") || plain, all = Math.abs(total - plain) <= 1 ? total + tax : total;
    const back = els(el(el(top, "MonetaryDetails"), "Refunds"), "Refund").reduce((a, r) => a + money(r, "RefundAmount"), 0);
    const parts = share(all, lines.map((l) => l.price)), at = Date.parse(text(top, "CreatedTime")) || Date.now();
    lines.forEach((l, i) => out.push({ key: "ebay:" + l.id, platform: "ebay", item: l.item, title: l.title, qty: l.qty, cost: parts[i], at, dead: cancelled || (back > 0 && back >= total) ? 1 : 0 }));
  }
  return out;
}
export async function saveBuys(env, list) {
  if (!list.length) return;
  await (await ownedDb(env)).prepare(`INSERT INTO owned_buys (key, platform, item, title, player, qty, cost, at, pics, dead, seen)
    SELECT value ->> 'key', value ->> 'platform', value ->> 'item', value ->> 'title', value ->> 'player', value ->> 'qty', value ->> 'cost', value ->> 'at', value ->> 'pics', value ->> 'dead', ? FROM json_each(?) WHERE true
    ON CONFLICT(key) DO UPDATE SET dead = excluded.dead, cost = CASE done WHEN '' THEN excluded.cost ELSE cost END`).bind(Date.now(), JSON.stringify(list)).run();
}
// New purchases, and ones cancelled or refunded since. eBay goes back 90 days at most; the first look takes all of it.
export async function syncBuys(env, minutes) {
  const s = (await getDoc(env, KEY)) || {}, now = Date.now();
  if (now - Math.max(s.at || 0, s.tried || 0) < minutes * 60e3) return;
  try {
    const token = await userToken(env);
    if (!token) return;
    const from = now - (s.at && now - s.at < 40 * DAY ? 45 : 89) * DAY;
    const all = await either(env, "buys", { allowed: (await signInMode(env)) === "all", old: () => tradingBuys(token, from, now),
      fresh: () => newBought(token, from, now - 2 * 60e3, share), compare: (a, b) => compareBought(a, b, from) });
    await saveBuys(env, all.some((b) => !b.title) ? await named(env, token, all) : all);
    await putDoc(env, KEY, { at: now, error: "" });
  } catch (e) { await putDoc(env, KEY, { ...s, tried: now, error: e.message }); }
}
async function tradingBuys(token, from, now) {
  const all = [];
  for (let page = 1, more = true; more && page <= 8; page++) {
    const xml = await trading(token, "GetOrders", `<CreateTimeFrom>${new Date(from).toISOString()}</CreateTimeFrom><CreateTimeTo>${new Date(now - 2 * 60e3).toISOString()}</CreateTimeTo>
<OrderRole>Buyer</OrderRole><OrderStatus>All</OrderStatus><Pagination><EntriesPerPage>100</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination><DetailLevel>ReturnAll</DetailLevel>`);
    all.push(...readOrders(xml)); more = text(xml, "HasMoreOrders") === "true";
  }
  return all;
}
// Purchases from the new API come without a title. Ones already on file keep their key and title; for the rest the listing
// says it, when eBay still shows it. Otherwise the card goes in under its item number, for the owner to name.
async function named(env, token, rows) {
  const known = (await (await ownedDb(env)).prepare("SELECT key, item, title, at FROM owned_buys WHERE platform = 'ebay'").all()).results;
  const pairs = pairUp(rows, known);
  await warmUp(env);
  let left = 15;
  const titles = await Promise.all(pairs.map(([r, k]) => k || left-- <= 0 ? null : browseListing(env, r.item)));
  return pairs.map(([r, k], i) => ({ ...r, key: k ? k.key : r.key, title: k?.title || titles[i]?.title || "eBay item " + r.item }));
}
export const buysStatus = async (env) => {
  const s = (await getDoc(env, KEY)) || {}, m = (await getDoc(env, MAIL)) || {};
  return { at: s.at || null, error: s.error || "", mail: { on: !!m.at, at: m.at || null, last: m.last || null } };
};

const tidyPics = (urls) => [...new Set(urls.filter(copyable).map((u) => u.replace(/\/s-l\d+\./i, "/s-l960.")))].slice(0, MAX_PICS);
// What a listing says: its category (a card, a box, something else), the player, and its photos.
export function readItem(xml) {
  const item = el(xml, "Item"), spec = els(el(item, "ItemSpecifics"), "NameValueList").find((n) => /^player/i.test(text(n, "Name")));
  const pics = els(el(item, "PictureDetails"), "PictureURL").map(unxml);
  const sport = els(el(item, "ItemSpecifics"), "NameValueList").find((n) => /^sport$/i.test(text(n, "Name")));
  return { cat: text(el(item, "PrimaryCategory"), "CategoryName") || "?", sport: sport ? text(sport, "Value").slice(0, 40) : "",
    qty: Math.max(1, (+text(item, "Quantity") || 1) - (+text(el(item, "SellingStatus"), "QuantitySold") || 0)), player: spec && els(spec, "Value").length === 1 ? text(spec, "Value").slice(0, 80) : "",
    pics: tidyPics(pics) };
}
// Browse first, then GetItem while eBay still has it (see listing.js).
async function getItem(env, token, id) {
  const b = await browseListing(env, id);
  if (b && b.qty != null) return { ...b, pics: tidyPics(b.pics) };
  const old = await trading(token, "GetItem", `<ItemID>${id.replace(/\D/g, "")}</ItemID><IncludeItemSpecifics>true</IncludeItemSpecifics><DetailLevel>ReturnAll</DetailLevel>`).then(readItem).catch(() => null);
  return old || (b && { ...b, qty: 10, pics: tidyPics(b.pics) });
}
// A few listings per call, so a long backlog stays inside Cloudflare's limits. The page calls until none are left.
export async function lookUp(env) {
  const DB = await ownedDb(env), L = (await DB.prepare("SELECT key, item FROM owned_buys WHERE platform = 'ebay' AND done = '' AND dead = 0 AND cat IS NULL AND looked < 3 ORDER BY looked, at DESC LIMIT 10").all()).results;
  if (!L.length) return;
  const token = await userToken(env);
  if (!token) return;
  await warmUp(env);
  const got = await Promise.all(L.map((b) => getItem(env, token, b.item)));
  await DB.batch(L.map((b, i) => got[i] ? DB.prepare("UPDATE owned_buys SET cat = ?, player = ?, pics = ?, looked = looked + 1 WHERE key = ?").bind(got[i].cat, got[i].player, JSON.stringify(got[i].pics), b.key)
    : DB.prepare("UPDATE owned_buys SET looked = looked + 1 WHERE key = ?").bind(b.key)));
}

// The same for what the owner has listed. Friends' listings are left alone, and so is one whose owner isn't settled yet.
export async function lookUpLists(env) {
  await cdb(env);
  const DB = await ownedDb(env), L = (await DB.prepare(`SELECT e.item_id AS item FROM cs_ebay e LEFT JOIN cs_items i ON i.ebay_id = e.item_id LEFT JOIN owned_lists l ON l.item = e.item_id
    WHERE i.id IS NULL AND e.state = 'active' AND e.hidden IN (1, 2) AND l.cat IS NULL AND COALESCE(l.looked, 0) < 3 ORDER BY l.looked, e.item_id LIMIT 12`).all()).results;
  const token = L.length && (await userToken(env));
  if (!token) return;
  await warmUp(env);
  const got = await Promise.all(L.map((b) => getItem(env, token, b.item)));
  await DB.batch(L.map((b, i) => DB.prepare(`INSERT INTO owned_lists (item, cat, sport, player, pics, qty, looked) VALUES (?, ?, ?, ?, ?, ?, 1) ON CONFLICT(item) DO UPDATE SET
    cat = excluded.cat, sport = excluded.sport, player = excluded.player, pics = excluded.pics, qty = excluded.qty, looked = looked + 1`)
    .bind(b.item, got[i]?.cat ?? null, got[i]?.sport ?? null, got[i]?.player ?? null, got[i] ? JSON.stringify(got[i].pics) : null, got[i]?.qty ?? 1)));
}

// ---------- photos ----------
// Listing photos disappear from eBay some weeks after a sale, so each card gets its own copies. A card the owner has
// listed shows the listing's own photos until the listing ends, which saves storage.
function copyable(u) { try { const x = new URL(u); return x.protocol === "https:" && /(^|\.)(ebayimg\.com|collx\.app)$/i.test(x.hostname); } catch { return false; } }
async function copy(env, u, first) {
  const r = await fetch(u, { headers: { accept: "image/jpeg,image/png,image/webp" } }), type = (r.headers.get("content-type") || "").split(";")[0];
  if (!r.ok || !PHOTO_TYPES.includes(type)) throw new Error("no photo");
  const buf = await r.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > 4 * 1024 * 1024) throw new Error("no photo");
  const id = await putPhoto(env, buf, type);
  if (first && /ebayimg\.com\//.test(u)) await small(env, u, id).catch(() => {});
  return "/_blob/" + id;
}
async function small(env, u, id) {
  const r = await fetch(u.replace(/\/s-l\d+\./i, "/s-l300."), { headers: { accept: "image/jpeg" } }), b = new Uint8Array(await r.arrayBuffer());
  if (r.ok && /image\/jpeg/.test(r.headers.get("content-type") || "") && b.length < 45000) await saveThumb(env, id, btoa(Array.from(b, (x) => String.fromCharCode(x)).join("")));
}
export async function copyPhotos(env) {
  if (!env.PHOTOS && !env.CARD_PHOTOS) return;
  await cdb(env);
  const DB = await ownedDb(env), L = (await DB.prepare(`SELECT id, photos FROM owned WHERE photos LIKE '%"https:%' AND photo_try < 3
    AND NOT (sold_at IS NULL AND buy_key IS NULL AND EXISTS (SELECT 1 FROM cs_ebay e WHERE e.item_id = owned.ebay_id AND e.state = 'active')) ORDER BY photo_try, added DESC LIMIT 5`).all()).results;
  for (const c of L) {
    const was = JSON.parse(c.photos), now = await Promise.all(was.map((u, i) => copyable(u) ? copy(env, u, !i).catch(() => u) : u));
    // Two copies of one card share photos, and a card can change while this runs: only swap what it still shows.
    const r = await DB.prepare("UPDATE owned SET photos = ?, photo_try = photo_try + 1 WHERE id = ? AND photos = ? RETURNING id").bind(JSON.stringify(now), c.id, c.photos).first();
    if (!r) await dropPhotos(env, now.filter((u) => !was.includes(u)));
  }
}
// Deletes stored photos no card shows any more.
export async function dropPhotos(env, urls) {
  const DB = await ownedDb(env);
  for (const u of urls) {
    const id = (/^\/_blob\/([0-9a-f]{32})$/.exec(u) || [])[1];
    if (id && !(await DB.prepare("SELECT 1 FROM owned WHERE instr(photos, ?) > 0").bind(id).first())) { await deletePhoto(env, id).catch(() => {}); await DB.prepare("DELETE FROM owned_thumbs WHERE photo = ?").bind(id).run(); }
  }
}

// ---------- CollX ----------
// An "Order Confirmation" email -> purchases. What counts as paid is the money charged plus CollX balance used: store
// credit isn't a cost. The email shows one photo a card.
export function readCollx(html, at) {
  const L = unxml(String(html).replace(/<!--[\s\S]*?-->/g, " ").replace(/<(style|title)[\s\S]*?<\/\1>/gi, " ").replace(/<img\b[^>]*?\bsrc="([^"]*)"[^>]*>/gi, "\n[img $1]\n").replace(/<[^>]+>/g, "\n"))
    .replace(/&nbsp;/g, " ").replace(/&#0?39;/g, "'").split("\n").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  const head = L.findIndex((s) => /^Order Number:?/i.test(s)), order = (/([A-Z0-9]{8,20})$/.exec(L[head]?.replace(/^Order Number:?\s*/i, "") || L[head + 1] || "") || [])[1];
  if (head < 0 || !order) return [];
  const cards = []; let seg = [], end = head;
  for (let i = head + 1; i < L.length && !/^(Original Price|Shipping|Total Charged)$/i.test(L[i]); i++) {
    const n = /^x\s?(\d{1,3})$/i.exec(L[i]);
    if (!n) { if (L[i] !== order) seg.push(L[i]); continue; }
    const pics = seg.map((s) => (/^\[img (.*)\]$/.exec(s) || [])[1]).filter((u) => u && copyable(u)), t = seg.filter((s) => !s.startsWith("[img")), price = t.filter((s) => /^\$[\d,.]+$/.test(s)).pop(), w = t.filter((s) => !/^\$/.test(s));
    seg = []; end = i;
    if (w.length < 2) continue;
    const num = (/^#\S+/.exec(w[1]) || [""])[0], name = w[1].slice(num.length).trim(), set = w[0].replace(/\s+-\s+/g, " "), tags = w.slice(2);
    const sn = tags.map((s) => /^SN\s?\/?(\d{1,4})$/i.exec(s)).find(Boolean), grade = tags.find((s) => /^(PSA|BGS|SGC|CGC|TAG)\b.*\d/i.test(s));
    const title = [set, name, num, tags.includes("AU") && !/\bauto/i.test(set) ? "Auto" : "", sn ? "/" + sn[1] : "", grade].filter(Boolean).join(" ").slice(0, 200);
    cards.push({ title, player: name.slice(0, 80), qty: +n[1], price: (cents((price || "0").replace(/[$,]/g, "")) || 0) * +n[1], pics });
  }
  const amount = (label) => { const i = L.findIndex((s, i) => i > end && label.test(s)), v = i < 0 ? null : L.slice(i + 1, i + 5).find((s) => /^\$[\d,.]+$/.test(s)); return v ? cents(v.replace(/[$,]/g, "")) : null; };
  const charged = amount(/^Total Charged$/i), balance = amount(/^Balance Applied$/i) || 0, sub = cards.reduce((a, c) => a + c.price, 0);
  const cost = charged == null ? (amount(/^Deal Price$/i) ?? sub) + (amount(/^Shipping$/i) || 0) : charged + balance, parts = share(cost, cards.map((c) => c.price));
  return cards.map((c, i) => ({ key: `collx:${order}#${i + 1}`, platform: "collx", item: null, title: c.title, player: c.player, qty: c.qty, cost: parts[i], at, pics: JSON.stringify(c.pics), dead: 0 }));
}
