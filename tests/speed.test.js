// node --test tests/*.test.js  (eBay and the database are faked)
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { onRequestGet as shop } from "../functions/api/shop.js";
import { ownShopListings } from "../functions/_lib/consign.js";
import { onRequestGet as summary } from "../functions/api/summary.js";

// Just enough of Cloudflare D1 on top of Node's own SQLite.
function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  db.exec("CREATE TABLE docs (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated INTEGER)");
  return { prepare: (sql) => stmt(sql), put: (k, v) => db.prepare("INSERT OR REPLACE INTO docs VALUES (?, ?, ?)").run(k, JSON.stringify(v), Date.now()) };
}
const setup = (cachedAgo) => {
  const DB = fakeD1();
  if (cachedAgo != null) DB.put("shop/listings", { at: Date.now() - cachedAgo, seller: "me", total: 1, sold: [], items: [{ id: "v1|111111|0", title: "Old card" }] });
  DB.put("shop/featured", { ids: ["111111", "999999"] });
  let searches = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/oauth2/token")) return Response.json({ access_token: "t", expires_in: 7200 });
    if (String(url).includes("ASPECT_REFINEMENTS")) return Response.json({});
    if (String(url).includes("legacy_item_id=222222")) return Response.json({ itemId: "v1|222222|0", localizedAspects: [{ name: "Sport", value: "Football" }, { name: "Player/Athlete", value: "Jared Goff" }], shippingOptions: [{ shippingCostType: "FIXED", shippingCost: { value: "4.50" } }] });
    searches++;
    return Response.json({ itemSummaries: [{ itemId: "v1|222222|0", title: "New card", image: { imageUrl: "https://i.ebayimg.com/x/s-l225.jpg" },
      price: { value: "5.00" }, buyingOptions: ["FIXED_PRICE"], seller: { username: "me" } }] });
  };
  const env = { DB, EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "s", EBAY_SELLER: "me" };
  const later = [];
  return { get: () => shop({ env, waitUntil: (p) => later.push(p) }), later, searches: () => searches, env };
};
const min = 60e3;

test("shop: a list under 10 minutes old is served as is", async () => {
  const s = setup(5 * min), r = await s.get(), j = await r.json();
  assert.equal(j.items[0].title, "Old card");
  assert.deepEqual(j.featured, ["111111"]);
  assert.equal(j.refreshing, undefined);
  assert.match(r.headers.get("cache-control"), /max-age=120/);
  assert.equal(s.later.length, 0);
});

test("shop: an older list is served at once, and only one refresh starts", async () => {
  const s = setup(11 * min), r = await s.get(), j = await r.json();
  assert.equal(j.items[0].title, "Old card");
  assert.equal(j.refreshing, true);
  assert.equal(r.headers.get("cache-control"), "no-store");
  await s.get();
  assert.equal(s.later.length, 1);
  await Promise.all(s.later);
  assert.equal(s.searches(), 1);
  const after = await (await s.get()).json();
  assert.equal(after.items[0].title, "New card");
  assert.deepEqual([after.items[0].sport, after.items[0].player, after.items[0].shipping], ["football", "Jared Goff", 4.5]);
  assert.equal(after.refreshing, undefined);
});

test("shop: with nothing saved, or a day-old list, it waits for eBay", async () => {
  for (const ago of [null, 25 * 60 * min]) {
    const s = setup(ago), j = await (await s.get()).json();
    assert.equal(j.items[0].title, "New card");
    assert.equal(s.later.length, 0);
  }
});

test("shop: eBay down shows the day-old list, or an error when there is none", async () => {
  for (const [ago, status] of [[25 * 60 * min, 200], [null, 500]]) {
    const s = setup(ago);
    globalThis.fetch = async () => new Response("no", { status: 500 });
    const r = await s.get(), j = await r.json();
    assert.equal(r.status, status);
    assert.equal(j.items.length, ago ? 1 : 0);
  }
});

test("summary counts only owned cards in real binders", async () => {
  const DB = fakeD1();
  DB.put("binder/collection", { owned: { 1: true, 2: true, 3: false } });
  DB.put("binder/collection-2025", { owned: { 7: true }, photos: { 7: "x" } });
  DB.put("binder/collection-2024", { photos: {} });
  DB.put("binder/added", { list: [] });
  assert.deepEqual(await (await summary({ env: { DB } })).json(), { counts: { 2024: 0, 2025: 1, 2026: 2 } });
});

test("listings from the account: every page is read, once each", async () => {
  const DB = fakeD1(), asked = [];
  DB.put("consign/ebay-user", { refresh: "r", access: "a", accessExp: Date.now() + 36e5 });
  globalThis.fetch = async (_, { body }) => {
    const page = +/<PageNumber>(\d+)</.exec(body)[1]; asked.push(page);
    return new Response(`<Ack>Success</Ack><ActiveList><ItemArray><Item><ItemID>${page}</ItemID><Title>Card ${page}</Title></Item></ItemArray>
      <PaginationResult><TotalNumberOfPages>3</TotalNumberOfPages></PaginationResult></ActiveList>`);
  };
  const list = await ownShopListings({ DB });
  assert.deepEqual(asked, [1, 2, 3]);
  assert.deepEqual(list.map((l) => l.title).sort(), ["Card 1", "Card 2", "Card 3"]);
});

test("shop: a long list fills in a part at a time; a ZIP-based shipping cost isn't shown as the price", async () => {
  const s = setup(null), asked = [], ebay = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const id = (String(url).match(/legacy_item_id=(\d+)/) || [])[1];
    if (id) { asked.push(id); return id === "300000" ? new Response("{}", { status: 404 }) : Response.json({ localizedAspects: [{ name: "Sport", value: "Baseball" }], shippingOptions: [{ shippingCostType: "CALCULATED", shippingCost: { value: "9.99" } }] }); }
    if (/oauth2|ASPECT/.test(String(url))) return ebay(url);
    return Response.json({ itemSummaries: Array.from({ length: 50 }, (_, i) => ({ itemId: "v1|" + (300000 + i) + "|0", title: "Card " + i, image: { imageUrl: "https://i.ebayimg.com/x.jpg" }, price: { value: "1" }, buyingOptions: ["FIXED_PRICE"], seller: { username: "me" } })) });
  };
  const sports = (j) => j.items.filter((x) => x.sport === "baseball").length;
  const first = await (await s.get()).json();
  assert.deepEqual([asked.length, sports(first), first.filling, first.items[1].shipping, first.items[1].shipType], [36, 35, true, null, "CALCULATED"]);
  s.env.DB.put("shop/listings", { ...first, at: Date.now() - 2 * min });      // two minutes on: still filling, so read again
  await s.get(); await Promise.all(s.later);
  const done = await (await s.get()).json();
  assert.deepEqual([asked.length, sports(done), done.filling], [50, 49, false]);
});
