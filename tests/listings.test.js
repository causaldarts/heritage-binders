import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { onRequest } from "../functions/api/owned.js";
import { makeToken, putDoc } from "../functions/_lib/auth.js";
import { cdb } from "../functions/_lib/consign.js";
import { ownedDb } from "../functions/_lib/owned.js";
import * as C from "../site/collection-math.js";

const DAY = 864e5, now = Date.now(), S = "Sports Mem, Cards & Fan Shop:Sports Trading Cards:Trading Card Singles";
const env = { DB: d1(), ADMIN_PASSWORD: "pw", PHOTOS: { kv: new Map(), async put(k, v) { this.kv.set(k, v); }, async delete(k) { this.kv.delete(k); } } };
const req = async (o, path = "?saved=1") => onRequest({ env, request: new Request("https://x/api/owned" + path, { ...o, headers: { authorization: "Bearer " + (await makeToken(env)) } }) });
const call = async (body) => { const r = await req(body ? { method: "POST", body: JSON.stringify(body) } : {}); assert.equal(r.status, 200); return r.json(); };
const sql = (q, ...a) => env.DB.raw.prepare(q).run(...a);
const ebay = (id, title, x = {}) => sql("INSERT INTO cs_ebay (item_id, title, price, state, hidden, sale, fees, sold_at, order_id, first_seen, last_seen) VALUES (?, ?, 2000, ?, ?, ?, ?, ?, ?, 1, 1)", id, title, x.sold ? "sold" : "active", x.hidden ?? 2, x.sold ? 1000 : null, x.sold ? 150 : null, x.sold || null, x.sold ? "o" + id : null);
const friend = (id) => sql("INSERT INTO cs_items (id, friend_id, title, platform, ebay_id, status, rate, added, updated) VALUES (?, 'f', 't', 'ebay', ?, 'listed', 20, 1, 1)", "i" + id, id);

test("which listings are baseball", () => {
  const is = (title, x) => C.isBaseball({ title, ...x });
  assert.equal(is("2024 Topps Chrome Joe Doe", { sport: "Baseball" }), true); assert.equal(is("2024 Bowman Joe Doe Auto"), true); assert.equal(is("2023 Topps Joe Doe Yankees"), true); assert.equal(is("2023 Topps Joe Doe Yankees"), true);
  assert.equal(is("2024 Bowman University Joe Doe"), false); assert.equal(is("2024 Bowman Joe Doe", { sport: "Basketball" }), false); assert.equal(is("2024 Panini Joe Doe"), null);
});

test("listings become cards once, friends' and other sports stay out, and look-alikes are asked about", async (t) => {
  await cdb(env); await ownedDb(env); await putDoc(env, "consign/ebay-user", { refresh: "r", access: "a", accessExp: now + 1e7 });
  await call({ action: "add", title: "2025 Bowman Chrome Jose Star Auto Blue /150", player: "Jose Star" });
  await call({ action: "add", title: "2024 Bowman Joe Twin Auto", player: "Joe Twin" });
  ebay("100000000001", "2025 Bowman Chrome Jose Star Auto Blue /150 Brewers"); ebay("100000000002", "Joe Twin 1st Bowman Auto"); ebay("100000000003", "2023 Topps Chrome Al New RC Cubs");
  ebay("100000000004", "2024 Prizm Hoop Guy"); ebay("100000000005", "Lot of 9 Topps baseball"); ebay("100000000006", "2022 Topps Friend Card Mets"); friend("100000000006"); ebay("100000000007", "2022 Topps Not Settled Mets", { hidden: 0 });
  const asked = [];
  t.mock.method(globalThis, "fetch", async (u, o) => { if (/ebayimg/.test(u)) return new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
    const id = /<ItemID>(\d+)/.exec(o.body)[1]; asked.push(id);
    return new Response(`<A><Ack>Success</Ack><Item><PictureDetails><PictureURL>https://i.ebayimg.com/images/g/${id}/s-l1600.jpg</PictureURL></PictureDetails><Quantity>3</Quantity><SellingStatus><QuantitySold>1</QuantitySold></SellingStatus><PrimaryCategory><CategoryName>${S}</CategoryName></PrimaryCategory><ItemSpecifics><NameValueList><Name>Sport</Name><Value>${id.endsWith("4") ? "Basketball" : "Baseball"}</Value></NameValueList></ItemSpecifics></Item></A>`); });
  let s = await call(); assert.equal(C.planListings(s.cards, s.listings).add.length, 0);                 // not before they're read
  s = await call({ action: "lists" }); assert.deepEqual(asked.sort().map((x) => x.at(-1)), ["1", "2", "3", "4", "5"]);
  let p = C.planListings(s.cards, s.listings); const star = s.cards.find((c) => /Star/.test(c.title)), twin = s.cards.find((c) => /Twin/.test(c.title));
  assert.deepEqual([p.add, p.same, p.ask.map((a) => [a.l.ebayId, a.ids])], [["100000000003"], [{ item: "100000000001", id: star.id }], [["100000000005", []], ["100000000002", [twin.id]]]]);
  s = await call({ action: "list", add: p.add, same: p.same }); s = await call({ action: "list", add: p.add, same: p.same });
  const al = s.cards.find((c) => /Al New/.test(c.title)); assert.equal(s.cards.length, 3); assert.deepEqual([al.qty, al.paid, al.via, al.photos.length], [2, null, "listing", 1]); assert.equal(s.cards.find((c) => c.id === star.id).photos.length, 1);
  s = await call({ action: "photos" }); assert.equal(env.PHOTOS.kv.size, 0);                            // the live listing's photos will do

  // A later list with the same card fills in what was paid instead of adding it again.
  const n = C.whatsNew([{ title: "2023 Topps Chrome Al New", player: "Al New", qty: 2, paid: 500, boughtAt: now, value: 900 }], s.cards); assert.deepEqual([n.add.length, n.link.length], [0, 1]);
  s = await call({ action: "load", link: n.link }); assert.equal(s.cards.find((c) => c.id === al.id).paid, 500);

  // Deleted, it stays away; sold, its photos are kept.
  s = await call({ action: "remove", id: al.id }); assert.equal(C.planListings(s.cards, s.listings).add.length, 0);
  sql("UPDATE cs_ebay SET state = 'sold', sale = 3000, fees = 400, sold_at = ?, order_id = 'z' WHERE item_id = '100000000001'", now);
  s = await call(); const m = C.matchSales(s.cards.filter((c) => !c.soldAt), s.sales); assert.deepEqual(m.sure, [{ key: "ebay:100000000001:z", ids: [star.id] }]);
  s = await call({ action: "match", matches: m.sure }); s = await call({ action: "photos" }); assert.equal(env.PHOTOS.kv.size, 1); assert.match(s.cards.find((c) => c.id === star.id).photos[0], /^\/_blob\//);
});

test("a sale of an unlisted card counts as sold once; one the list already has isn't counted twice", async () => {
  await call({ action: "load", cards: [{ title: "2025 Bowman Draft Kay Kent Auto", player: "Kay Kent", qty: 1, paid: 1000, soldAt: now - 2 * DAY, sale: 1000 }] });
  ebay("200000000001", "2025 Bowman Draft Kay Kent 1st Auto", { sold: now - DAY }); ebay("200000000002", "1977 Topps Old Guy", { sold: now - DAY });
  const split = (s) => C.matchSales(s.cards.filter((c) => !c.soldAt), s.sales, s.cards.filter((c) => c.soldAt));
  let s = await call(), m = split(s); const kent = s.cards.find((c) => /Kent/.test(c.title));
  assert.deepEqual([m.past, m.none.map((x) => x.key)], [[{ key: "ebay:200000000001:o200000000001", ids: [kent.id] }], ["ebay:200000000002:o200000000002"]]);
  const was = s.cards.length, body = { action: "past", add: m.none.map((x) => x.key), same: m.past };
  s = await call(body); s = await call(body); assert.equal(s.cards.length, was + 1); assert.equal(s.sales.length, 0);
  const old = s.cards.find((c) => /Old Guy/.test(c.title)); assert.deepEqual([old.sale, old.net, old.platform, old.via, old.paid], [1000, 850, "ebay", "sale", null]); assert.equal(s.cards.find((c) => c.id === kent.id).net, 850);
  friend("200000000002"); s = await call(); assert.equal(s.cards.length, was);                           // given to a friend after all
  s = await call({ action: "remove", id: kent.id }); assert.equal(s.sales.length, 0);
});

test("sold-price lookups and the owner's own photos", async () => {
  let s = await call({ action: "add", title: "2020 Topps Pat Slab PSA 9", value: "5" }); const c = s.cards.find((c) => /Slab/.test(c.title)), r = { source: "compsniper", prices: { raw: 10, psa10: 99.5, psa9: 40.25 }, counts: { raw: 4 }, pop: { total: 50, gemRate: 30 }, card: { id: "1", name: "Pat", set: "2020 Topps", url: "javascript:x" } };
  assert.deepEqual([C.marketFrom(c.title, r.prices), C.marketFrom("2020 Topps Pat", r.prices), C.marketFrom("x PSA 8", r.prices), C.marketFrom("x BGS 9", r.prices)], [4025, 1000, null, null]);
  s = await call({ action: "price", id: c.id, r, value: 4025 }); let x = s.cards.find((y) => y.id === c.id); assert.deepEqual([x.value, x.prices.prices.psa10, x.prices.prices.psa8, x.prices.card.url], [4025, 99.5, null, ""]);
  const send = async (n, type = "image/jpeg") => { const f = new FormData(); for (let i = 0; i < n; i++) f.append("photo", new Blob([new Uint8Array([i])], { type }), "a.jpg"); return req({ method: "POST", body: f }, "?photos=" + c.id); };
  const before = env.PHOTOS.kv.size; s = await (await send(2)).json(); x = s.cards.find((y) => y.id === c.id); assert.equal(x.photos.length, 2);
  assert.equal((await send(1, "text/html")).status, 400); assert.equal((await send(5)).status, 400);
  for (let i = 0; i < 2; i++) await send(4); assert.equal((await send(1)).status, 400); assert.equal(env.PHOTOS.kv.size, before + 10);
  s = await call({ action: "unphoto", id: c.id, url: x.photos[0] }); assert.equal(s.cards.find((y) => y.id === c.id).photos.length, 9); assert.equal(env.PHOTOS.kv.size, before + 9);
  assert.equal((await onRequest({ env, request: new Request("https://x/api/owned?photos=" + c.id, { method: "POST" }) })).status, 401);
});
