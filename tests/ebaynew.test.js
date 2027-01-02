import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { getDoc, putDoc } from "../functions/_lib/auth.js";
import { compareListings, newListings, pairUp, readBought, SHUTOFF } from "../functions/_lib/ebaynew.js";
import { authUrl, cdb, ebayStatus, finishSignIn, makeState, stateMode, stateOk, sync, userToken } from "../functions/_lib/consign.js";
import { ownedDb } from "../functions/_lib/owned.js";
import { share, syncBuys } from "../functions/_lib/buys.js";

// Made-up answers in the shape of eBay's published GraphQL schema.
const DAY = 864e5, money = (v) => ({ original: { value: v } });
const listing = (id, title, price, x = {}) => ({ listingId: id, listing: { __typename: "SingleSkuListing", sellerProduct: { title, images: [{ ebayImageUrl: "https://i.ebayimg.com/images/g/b/s-l1600.jpg", order: 2 }, { ebayImageUrl: "https://i.ebayimg.com/images/g/a/s-l1600.jpg", order: 1 }] },
  listingTerms: { listingFormat: x.bid ? "AUCTION" : "FIXED_PRICE", bestOfferTerms: { acceptBestOffer: true }, lifecycleTerms: { startAt: "2026-12-01T00:00:00Z", scheduledEndAt: null } },
  items: [{ sku: x.sku ?? null, itemTerms: { pricingTerms: { fixedPrice: x.bid ? null : money(price), auctionPrice: x.bid ? { startingBidPrice: money("0.99") } : null } },
    auctionDataSummary: x.bid ? { endAtOrAfter: "2027-01-05T00:00:00Z", bidStatistics: { userSubmittedBidCount: 3 }, leadingBid: { bidAmount: money(price) } } : null }] } });
const live = (L, page = {}) => ({ data: { sellerListingSearch: { activeListings: { __typename: "SellerListings", pagination: { nextCursor: null, totalElements: L.length, ...page }, listings: L } } } });
const bought = ({ id, item, price, ship = 0, tax = 0, total = price + ship + tax, at, state = { __typename: "OrderConfirmed" } }) => ({ orderId: id, placedAt: new Date(at).toISOString(), orderState: state,
  totals: { orderTotal: money(total), subtotal: money(price), shippingTotal: money(ship), packageHandlingTotal: money(0), taxTotal: money(tax) },
  orderLineItems: [{ orderLineItemId: "N" + id, lineItemTotals: { subtotal: money(price) }, lineItem: { __typename: "ContractListingItem", quantity: 1, item: { itemId: "z", itemIdRestReference: `v1|${item}|0` } } }] });
const orders = (L) => ({ data: { orders: { buyerOrders: { pagination: { nextCursor: null }, orders: L } } } });
const oldItem = (id, title, price, x = {}) => `<Item><ItemID>${id}</ItemID><Title>${title}</Title>${x.sku ? `<SKU>${x.sku}</SKU>` : ""}<SellingStatus><CurrentPrice currencyID="USD">${price}</CurrentPrice></SellingStatus><ListingType>FixedPriceItem</ListingType></Item>`;
const oldList = (rows) => `<R><Ack>Success</Ack><ActiveList>${rows.join("")}<PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult></ActiveList></R>`;
const oldOrders = (L) => `<R><Ack>Success</Ack><HasMoreOrders>false</HasMoreOrders><OrderArray>${L.map((o) => `<Order><OrderStatus>Completed</OrderStatus><CreatedTime>${new Date(o.at).toISOString()}</CreatedTime><PaidTime>x</PaidTime><Total>${o.total}</Total><TransactionArray><Transaction><Item><ItemID>${o.item}</ItemID><Title>${o.title}</Title></Item><QuantityPurchased>1</QuantityPurchased><TransactionPrice>${o.total}</TransactionPrice><OrderLineItemID>${o.item}-1</OrderLineItemID></Transaction></TransactionArray></Order>`).join("")}</OrderArray></R>`;
const gone = () => new Response("gone", { status: 410 });

const DB = d1(), env = { DB, ADMIN_PASSWORD: "pw", EBAY_CLIENT_ID: "i", EBAY_CLIENT_SECRET: "s", EBAY_RUNAME: "ru" };
const start = async (mode) => { await cdb(env); await ownedDb(env); for (const t of ["cs_ebay", "cs_items", "cs_friends", "owned_buys"]) DB.raw.exec("DELETE FROM " + t); DB.raw.exec("DELETE FROM docs WHERE k LIKE 'ebay/%' OR k LIKE 'owned/%' OR k = 'consign/sync'");
  await putDoc(env, "consign/ebay-user", { refresh: "r", access: "a", accessExp: 4e12, mode }); };
const world = { old: null, fresh: null, buysOld: null, buysNew: null };
const fake = (t, calls = []) => t.mock.method(globalThis, "fetch", async (u, o) => {
  if (/oauth2/.test(u)) return Response.json({ access_token: "app", expires_in: 7200, refresh_token: "r2" });
  if (/fulfillment/.test(u)) return Response.json({ orders: [] });
  if (/graphql/.test(u)) { const b = JSON.parse(o.body), buys = /buyerOrders/.test(b.query); calls.push(buys ? "newBuys" : "newList"); const v = buys ? world.buysNew : world.fresh; return typeof v === "function" ? v(b.variables.input) : v ? Response.json(v) : gone(); }
  const call = o?.headers?.["X-EBAY-API-CALL-NAME"]; if (call) calls.push(call);
  if (call === "GetMyeBaySelling") return world.old ? new Response(world.old) : gone();
  if (call === "GetOrders") return world.buysOld ? new Response(world.buysOld) : gone();
  return gone();
});
const A = "100000000001", B = "100000000002", ids = () => DB.raw.prepare("SELECT item_id FROM cs_ebay WHERE state = 'active' ORDER BY 1").all().map((r) => r.item_id);

test("live listings: fields, pages, and never a short list", async (t) => {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (u, o) => { const { input } = JSON.parse(o.body).variables; asked.push(input.pagination);
    return Response.json(input.pagination.pageCursor ? live([listing(B, "Two", "5.00", { bid: 1 })], { totalElements: 2 }) : live([listing(A, "One", "12.50", { sku: "NICKW-1" })], { totalElements: 2, nextCursor: "1" })); });
  const L = await newListings("t");
  assert.deepEqual(L.map((l) => [l.item_id, l.title, l.price, l.sku, l.auction, l.bids, l.image]), [[A, "One", 1250, "NICKW-1", false, 0, "https://i.ebayimg.com/images/g/a/s-l500.jpg"], [B, "Two", 500, "", true, 3, "https://i.ebayimg.com/images/g/a/s-l500.jpg"]]);
  assert.deepEqual(asked, [{ maxPageSize: 100 }, { pageCursor: "1", pageIndex: 1 }]);
  for (const [a, why] of [[live([listing(A, "One", "1")], { totalElements: 2 }), /only 1 of 2/], [{ data: null, errors: [{ message: "no scope" }] }, /no scope/], [live([{ listingId: A, listing: null }]), /incomplete/]]) {
    t.mock.method(globalThis, "fetch", async () => Response.json(a)); await assert.rejects(newListings("t"), why);
  }
  assert.equal(compareListings([{ item_id: A, title: "x", price: 1, sku: "" }], [{ item_id: A, title: "x", price: 2, sku: null }]).note, "1 with another price");
});

test("old sign-in: only the old calls, as before", async (t) => {
  await start(undefined); const calls = []; fake(t, calls); world.old = oldList([oldItem(A, "One", "12.50")]); world.fresh = live([]);
  assert.equal((await sync(env)).listings, 1); assert.ok(!calls.includes("newList"));
});

test("the new listings call is only compared until the old one stops, then takes over if it has matched", async (t) => {
  await start("sell"); const calls = []; fake(t, calls);
  world.old = oldList([oldItem(A, "One", "12.50"), oldItem(B, "Two", "5.00")]); world.fresh = live([listing(A, "One", "12.50")]);
  await sync(env); assert.deepEqual(ids(), [A, B]); let s = (await ebayStatus(env)).checks.listings; assert.equal(s.ok, false); assert.match(s.note, /1 missing/);
  world.old = null; assert.ok((await sync(env)).error); assert.deepEqual(ids(), [A, B]);                       // not proven: nothing is marked ended
  world.old = oldList([oldItem(A, "One", "12.50"), oldItem(B, "Two", "5.00")]); world.fresh = live([listing(A, "One", "12.50"), listing(B, "Two", "5.00")]);
  await putDoc(env, "ebay/new-listings", { ...s, at: 1 }); await sync(env); assert.equal((await ebayStatus(env)).checks.listings.ok, true);
  calls.length = 0; await sync(env); assert.ok(!calls.includes("newList"));                                        // once a day is enough
  world.old = null; world.fresh = live([listing(A, "One", "12.50")]); assert.equal((await sync(env)).ok, true); assert.deepEqual(ids(), [A]);
  world.fresh = null; assert.ok((await sync(env)).error); assert.deepEqual(ids(), [A]);
});

test("from the shutoff date the new call is asked first, and an old sign-in says what to do", async (t) => {
  await start("all"); const calls = []; fake(t, calls); world.old = null; world.fresh = live([listing(A, "One", "1.00")]);
  t.mock.method(Date, "now", () => SHUTOFF + DAY);
  await sync(env); assert.deepEqual(ids(), [A]); assert.ok(!calls.includes("GetMyeBaySelling"));
  await start(""); assert.match((await sync(env)).error, /Update the eBay sign-in/);
});

test("purchases: cost, refunds, and lines that aren't listings", () => {
  const at = Date.now() - DAY, one = (x) => readBought([bought({ id: "1", item: A, price: 30, ship: 4, tax: 2.5, at, ...x })], share)[0];
  assert.deepEqual([one().cost, one().item, one().dead, one().key], [3650, A, 0, "ebay:N1"]); assert.equal(one({ total: 34 }).cost, 3650);   // total without the tax
  assert.equal(one({ state: { __typename: "OrderCancelled" } }).dead, 1); assert.equal(one({ state: { __typename: "OrderConfirmed", refundState: { __typename: "ContractFullyRefunded" } } }).dead, 1);
  assert.equal(one({ state: { __typename: "OrderConfirmed", refundState: { __typename: "ContractPartiallyRefunded" } } }).dead, 0); assert.equal(one({ state: { __typename: "OrderPlaced" } }), undefined);
  const k = [{ key: "a", item: A, at }, { key: "b", item: A, at: at - 5 * DAY }], r = [{ key: "n1", item: A, at: at - 5 * DAY + 9 }, { key: "n2", item: A, at: at + 9 }, { key: "n3", item: B, at }];
  assert.deepEqual(pairUp(r, k).map(([, x]) => x?.key), ["b", "a", undefined]);
});

test("purchases after the shutoff: none twice, titles kept, a new one named from its listing or its number", async (t) => {
  await start("all"); fake(t); const at = Date.now() - 3 * DAY, rows = () => DB.raw.prepare("SELECT key, title, cost FROM owned_buys ORDER BY title").all().map((r) => ({ ...r }));
  world.buysOld = oldOrders([{ item: A, title: "Star Auto", total: "36.50", at }]); world.buysNew = orders([bought({ id: "1", item: A, price: 30, ship: 4, tax: 2.5, at: at + 5000 })]);
  await syncBuys(env, 0); assert.equal((await ebayStatus(env)).checks.buys.ok, true); const was = rows(); assert.equal(was.length, 1);
  world.buysOld = null; world.buysNew = orders([bought({ id: "2", item: B, price: 5, at: at + DAY }), bought({ id: "1", item: A, price: 30, ship: 4, tax: 2.5, at: at + 5000 })]);
  await syncBuys(env, 0); await syncBuys(env, 0);
  assert.deepEqual(rows(), [was[0], { key: "ebay:N2", title: "eBay item " + B, cost: 500 }].sort((a, b) => (a.title < b.title ? -1 : 1)));
});

test("sign-in: the permissions asked for are the ones renewed, and an old sign-in renews with the old ones", async (t) => {
  await start(undefined); const asked = [];
  t.mock.method(globalThis, "fetch", async (u, o) => { if (/oauth2/.test(u)) asked.push(new URLSearchParams(o.body).get("scope")); return /oauth2/.test(u) ? Response.json({ access_token: "x", refresh_token: "r", expires_in: 7200 }) : gone(); });
  await putDoc(env, "consign/ebay-user", { refresh: "r" }); await userToken(env); assert.equal(asked.pop().split(" ").length, 2);
  const st = await makeState(env, "all"); assert.equal(await stateOk(env, st), true); assert.equal(stateMode(st), "all"); assert.equal(await stateOk(env, st.replace("-all", "-sell")), false);
  assert.match(decodeURIComponent(authUrl(env, st)), /sell\.listing\.read .*buy\.order\.read/); assert.doesNotMatch(decodeURIComponent(authUrl(env, await makeState(env))), /listing/);
  await finishSignIn(env, "code", stateMode(st)); await putDoc(env, "consign/ebay-user", { ...(await getDoc(env, "consign/ebay-user")), accessExp: 0 }); await userToken(env); assert.match(asked.pop(), /buy\.order\.read/);
});
