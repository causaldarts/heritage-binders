import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { putDoc, getDoc } from "../functions/_lib/auth.js";
import { fromBrowse } from "../functions/_lib/listing.js";
import { cdb, ebayUserId, importYear } from "../functions/_lib/consign.js";
import { ownedDb } from "../functions/_lib/owned.js";
import { lookUpLists } from "../functions/_lib/buys.js";

// Made-up listings in the shape eBay documents for Browse getItem.
const item = (x = {}) => ({ categoryPath: "Sports Mem, Cards & Fan Shop|Sports Trading Cards|Trading Card Singles", image: { imageUrl: "https://i.ebayimg.com/images/g/a/s-l1600.jpg" },
  additionalImages: [{ imageUrl: "https://i.ebayimg.com/images/g/b/s-l1600.jpg" }, { imageUrl: "https://evil.example/c.jpg" }],
  localizedAspects: [{ name: "Sport", value: "Basketball" }, { name: "Player/Athlete", value: "Ken Griffey, Jr." }], estimatedAvailabilities: [{ estimatedAvailableQuantity: 2 }], ...x });
const now = Date.now();
const DB = d1();
const fresh = async () => { const env = { DB, ADMIN_PASSWORD: "pw", EBAY_CLIENT_ID: "i", EBAY_CLIENT_SECRET: "s" }; await cdb(env); await ownedDb(env);
  for (const t of ["cs_ebay", "cs_items", "cs_friends", "owned_lists"]) DB.raw.exec("DELETE FROM " + t); DB.raw.exec("DELETE FROM docs WHERE k LIKE 'shop/%'");
  await putDoc(env, "consign/ebay-user", { refresh: "r", access: "a", accessExp: now + 1e7 }); return env; };

test("Browse details read like the old ones", () => {
  const b = fromBrowse(item());
  assert.deepEqual([b.cat, b.sport, b.qty, b.player], ["Sports Mem, Cards & Fan Shop:Sports Trading Cards:Trading Card Singles", "Basketball", 2, "Ken Griffey, Jr."]);
  const two = fromBrowse(item({ localizedAspects: [{ name: "Player/Athlete", value: "Jose Star, Jane Doe" }], estimatedAvailabilities: [{ availabilityThreshold: 10, availabilityThresholdType: "MORE_THAN" }] }));
  assert.deepEqual([two.player, two.qty, two.sport], ["", null, ""]); assert.equal(fromBrowse({}).cat, "?");
});

test("a listing is read from Browse; GetItem is only asked about what Browse doesn't know, and its loss breaks nothing", async (t) => {
  const env = await fresh(), old = []; let gone = false, signIns = 0;
  t.mock.method(globalThis, "fetch", async (u, o) => {
    if (/oauth2/.test(u)) { signIns++; return Response.json({ access_token: "app", expires_in: 7200 }); }
    const id = (/legacy_item_id=(\d+)/.exec(u) || [])[1];
    if (id) return id.endsWith("1") ? Response.json(item()) : Response.json({ errors: [{ message: "not found" }] }, { status: 404 });
    old.push(/<ItemID>(\d+)/.exec(o.body)[1]);
    return gone ? new Response("gone", { status: 410 }) : new Response(`<A><Ack>Success</Ack><Item><Quantity>1</Quantity><PrimaryCategory><CategoryName>Old</CategoryName></PrimaryCategory></Item></A>`);
  });
  const add = (id) => env.DB.raw.prepare("INSERT INTO cs_ebay (item_id, title, state, hidden, first_seen, last_seen) VALUES (?, 't', 'active', 2, 1, 1)").run(id);
  const row = (id) => ({ ...env.DB.raw.prepare("SELECT cat, sport, qty, player, pics, looked FROM owned_lists WHERE item = ?").get(id) });
  add("100000000001"); add("100000000002"); await lookUpLists(env);
  const a = row("100000000001"); assert.deepEqual([a.sport, a.qty, a.player, JSON.parse(a.pics)], ["Basketball", 2, "Ken Griffey, Jr.", ["https://i.ebayimg.com/images/g/a/s-l960.jpg", "https://i.ebayimg.com/images/g/b/s-l960.jpg"]]);
  assert.equal(row("100000000002").cat, "Old"); assert.deepEqual(old, ["100000000002"]); assert.equal(signIns, 1);
  gone = true; add("100000000011"); add("100000000012"); await lookUpLists(env);
  assert.equal(row("100000000011").sport, "Basketball"); assert.deepEqual([row("100000000012").cat, row("100000000012").looked], [null, 1]);
});

test("the year's sales still sort by sport", async (t) => {
  const env = await fresh(), y = new Date().getUTCFullYear();
  env.DB.raw.exec("INSERT INTO cs_friends (id, name, code, link, rate, created) VALUES ('f', 'R', 'RYANW', 'l', 20, 1)");
  t.mock.method(globalThis, "fetch", async (u) => {
    if (/oauth2/.test(u)) return Response.json({ access_token: "app", expires_in: 7200 });
    if (/fulfillment/.test(u)) return Response.json({ orders: [{ orderId: "o", creationDate: new Date(Date.UTC(y, 0, 1, 7)).toISOString(), lineItems: [{ legacyItemId: "100000000001", title: "Some Card", lineItemCost: { value: "10.00" } }] }] });
    return Response.json(item());
  });
  const r = await importYear(env, y); assert.deepEqual([r.friends, r.done], [{ R: 1 }, true]);
});

test("the account name is asked for once and survives the shutoff", async (t) => {
  const env = await fresh(); let calls = 0, name = "my_shop", dead = false;
  t.mock.method(globalThis, "fetch", async () => { calls++; return dead ? new Response("gone", { status: 410 }) : new Response(`<R><User><UserID>${name}</UserID></User></R>`); });
  assert.equal(await ebayUserId(env), "my_shop"); assert.equal(await ebayUserId(env), "my_shop"); assert.equal(calls, 1);
  name = "renamed"; assert.equal(await ebayUserId(env, { fresh: true }), "renamed"); assert.equal((await getDoc(env, "shop/seller")).name, "renamed");
  dead = true; assert.equal(await ebayUserId(env, { fresh: true }), "renamed");
});
