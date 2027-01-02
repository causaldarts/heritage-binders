import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { onRequest } from "../functions/api/owned.js";
import { onRequestPost as mailPost } from "../functions/api/buys.js";
import { makeToken, putDoc } from "../functions/_lib/auth.js";
import { readOrders, readCollx, readItem, share, syncBuys } from "../functions/_lib/buys.js";
import { cdb } from "../functions/_lib/consign.js";
import * as C from "../site/collection-math.js";

// Made-up orders in the shape eBay documents for GetOrders.
const DAY = 864e5, iso = (t) => new Date(t).toISOString();
const line = ({ id, title, price, tax = 0, qty = 1 }) => `<Transaction><Buyer><Email>x</Email></Buyer><Item><ItemID>${id}</ItemID><Site>US</Site><Title>${title}</Title></Item><QuantityPurchased>${qty}</QuantityPurchased><TransactionID>9${id}</TransactionID>
<TransactionPrice currencyID="USD">${price}</TransactionPrice><eBayCollectAndRemitTaxes><TotalTaxAmount currencyID="USD">${tax}</TotalTaxAmount><TaxDetails><TaxAmount currencyID="USD">${tax}</TaxAmount></TaxDetails></eBayCollectAndRemitTaxes><OrderLineItemID>${id}-9${id}</OrderLineItemID></Transaction>`;
const order = ({ at, total, ship = 0, lines, paid = true, status = "Completed", extra = "" }) => `<Order><OrderID>1</OrderID><OrderStatus>${status}</OrderStatus><AdjustmentAmount currencyID="USD">0.0</AdjustmentAmount><CheckoutStatus><Status>Complete</Status></CheckoutStatus><CreatedTime>${iso(at)}</CreatedTime>
<ShippingServiceSelected><ShippingServiceCost currencyID="USD">${ship}</ShippingServiceCost></ShippingServiceSelected><Total currencyID="USD">${total}</Total><TransactionArray>${lines.map(line).join("")}</TransactionArray>${paid ? `<PaidTime>${iso(at)}</PaidTime>` : ""}${extra}</Order>`;
const page = (orders) => `<GetOrdersResponse><Ack>Success</Ack><HasMoreOrders>false</HasMoreOrders><OrderArray>${orders.join("")}</OrderArray></GetOrdersResponse>`;
const two = [{ id: "111111111111", title: "2026 Bowman Chrome Jose Star 1st Auto &amp; more", price: 30, tax: 2.5 }, { id: "222222222222", title: "2024 Topps Jane Doe RC", price: 10, tax: 0.83 }];

test("an eBay order: shipping and tax shared by price, to the cent; unpaid wins left out", () => {
  const at = Date.now() - DAY;
  for (const total of ["44.00", "47.33"]) {                                            // eBay's total without and with the sales tax
    const L = readOrders(page([order({ at, total, ship: 4, lines: two }), order({ at, total: "5", lines: [{ id: "3", title: "x", price: 5 }], paid: false, status: "Active" })]));
    assert.equal(L.length, 2); assert.equal(L[0].cost + L[1].cost, 4733); assert.equal(L[0].cost, 3550);
    assert.equal(L[0].title, "2026 Bowman Chrome Jose Star 1st Auto & more"); assert.equal(L[0].key, "ebay:111111111111-9111111111111"); assert.equal(L[0].dead, 0);
  }
  const back = '<MonetaryDetails><Refunds><Refund><RefundAmount currencyID="USD">5.00</RefundAmount></Refund></Refunds></MonetaryDetails>';
  assert.equal(readOrders(page([order({ at, total: "5.00", lines: [{ id: "3", title: "x", price: 5 }], extra: back })]))[0].dead, 1);
  assert.equal(readOrders(page([order({ at, total: "9.00", lines: [{ id: "3", title: "x", price: 9 }], extra: back })]))[0].dead, 0);
  assert.deepEqual(share(100, [1, 1, 1]).reduce((a, x) => a + x, 0), 100); assert.deepEqual(share(7, [0, 0]).reduce((a, x) => a + x, 0), 7);
});

const mail = ({ id = "ABC123DEF456", cards, rows }) => `<html><style>x</style><h2>Order Details</h2><p><strong>Order Number:</strong> ${id}</p>${cards.map((c) => `<!-- CARD ROW --><td><img src="${c.img || "https://media.cdn.collx.app/pi/1-1-a.jpg"}" alt=""/></td><h4> ${c.set} </h4><!-- n --><h3> ${c.name} </h3><span>Near Mint</span>${(c.tags || []).map((t) => `<span>${t}</span>`).join("")}
<img src="http://icons.example/tag.png"/><strong> ${c.price} </strong><span> x${c.qty || 1} </span>`).join("")}${rows.map(([k, v]) => `<tr><td><span> ${k} </span></td><td><strong> ${v} </strong></td></tr>`).join("")}`;
test("a CollX confirmation: names, numbering, photo, and what was really paid", () => {
  const L = readCollx(mail({ cards: [{ set: "2025 Bowman Chrome - Prospect Autographs Blue Refractors", name: "#CPA-JS Jose Star", tags: ["AU", "SN150"], price: "$30.00" }, { set: "2024 Topps - Chrome", name: "#12 D&#39;Angelo Doe", price: "$10.00", qty: 2, img: "https://evil.example/x.jpg" }],
    rows: [["Original Price", "$50.00"], ["Deal Price", "$40.00"], ["Shipping", "$1.00"], ["Credit Applied", "$5.00"], ["Balance Applied", "$9.00"], ["Total Charged", "$30.00"]] }), 5);
  assert.deepEqual(L.map((x) => [x.key, x.title, x.player, x.qty, x.cost]), [["collx:ABC123DEF456#1", "2025 Bowman Chrome Prospect Autographs Blue Refractors Jose Star #CPA-JS /150", "Jose Star", 1, 2340], ["collx:ABC123DEF456#2", "2024 Topps Chrome D'Angelo Doe #12", "D'Angelo Doe", 2, 1560]]);
  assert.deepEqual(L.map((x) => JSON.parse(x.pics).length), [1, 0]);
  assert.deepEqual(readCollx("<p>Your order has shipped</p>", 1), []);
});

test("which purchases are cards, and which are already here", () => {
  const now = Date.now(), S = "Sports Mem, Cards & Fan Shop:Sports Trading Cards:Trading Card Singles", b = (key, title, x) => ({ key, platform: "ebay", title, at: now, cat: S, looked: 1, dead: 0, ...x });
  const card = (id, title, x) => ({ id, title, player: "", qty: 1, added: now - 10 * DAY, ...x });
  const cards = [card("a", "2025 Bowman Chrome Jose Star Auto", { player: "Jose Star", boughtAt: now - DAY }), card("b", "2024 Bowman Joe Twin Auto", { player: "Joe Twin", boughtAt: now - 60 * DAY })];
  const m = C.matchBuys(cards, [b("1", "2025 Bowman Chrome JOSE STAR 1st Auto CPA-JS Brewers"), b("2", "2024 Bowman Joe Twin Auto CPA-JT"), b("3", "Lot of 5 2024 Topps cards"), b("4", "Ultra Pro sleeves", { cat: "Sporting Goods" }), b("5", "2024 Hobby box", { cat: "Sports Trading Cards:Sealed Trading Card Boxes" }),
    b("6", "1977 Topps Star Wars #2", { at: now - 30 * DAY }), b("7", "?", { cat: null }), b("8", "?", { cat: null, looked: 3 }), b("9", "x", { dead: 1 })]);
  assert.deepEqual(m.same, [{ key: "1", id: "a" }]);
  assert.deepEqual([m.add, m.ask, m.before, m.other, m.back].map((L) => L.map((x) => x.key)), [["2"], ["3", "5", "8"], ["6"], ["4"], ["9"]]);
});

const env = { DB: d1(), ADMIN_PASSWORD: "pw", PHOTOS: { kv: new Map(), async put(k, v, o) { this.kv.set(k, v); }, async delete(k) { this.kv.delete(k); } } };
const call = async (body, path = "?saved=1") => { const r = await onRequest({ env, request: new Request("https://x/api/owned" + (body ? "" : path), { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + (await makeToken(env)) }, body: body && JSON.stringify(body) }) }); assert.equal(r.status, 200); return r.json(); };

test("from eBay to the collection: added once, photos kept, refund asked about, photos deleted with the card", async (t) => {
  const now = Date.now(); let refunded = false; const asked = [];
  t.mock.method(globalThis, "fetch", async (u, o) => {
    if (/ebayimg/.test(u)) return new Response(new Uint8Array([1, 2]), { headers: { "content-type": "image/jpeg" } });
    const what = o.headers["X-EBAY-API-CALL-NAME"]; asked.push(what);
    if (what === "GetOrders") { assert.match(o.body, /<OrderRole>Buyer</); return new Response(page([order({ at: now - 1000, total: "44.00", ship: 4, lines: two, status: refunded ? "Cancelled" : "Completed" })])); }
    return new Response(`<GetItemResponse><Ack>Success</Ack><Item><ItemID>1</ItemID><PictureDetails><GalleryURL>https://i.ebayimg.com/images/g/a/s-l140.jpg</GalleryURL><PictureURL>https://i.ebayimg.com/images/g/a/s-l1600.jpg</PictureURL><PictureURL>https://i.ebayimg.com/images/g/b/s-l1600.jpg</PictureURL><PictureURL>https://evil.example/c.jpg</PictureURL></PictureDetails>
<PrimaryCategory><CategoryID>261328</CategoryID><CategoryName>Sports Trading Cards:Trading Card Singles</CategoryName></PrimaryCategory><ItemSpecifics><NameValueList><Name>Player/Athlete</Name><Value>Jose Star</Value></NameValueList></ItemSpecifics></Item></GetItemResponse>`);
  });
  await cdb(env); await putDoc(env, "consign/ebay-user", { refresh: "r", access: "a", accessExp: now + 1e7 });
  await call({ action: "add", title: "2020 Topps Old Card", bought: "2020-01-01" });
  env.DB.raw.exec("UPDATE owned SET added = added - 100000");
  await syncBuys(env, 0); let s = await call(null);
  assert.equal(s.buys.length, 2); assert.equal(C.matchBuys(s.cards, s.buys).add.length, 0);       // not before the listing is read
  s = await call({ action: "look" }); let m = C.matchBuys(s.cards, s.buys); assert.equal(m.add.length, 2); assert.equal(s.buys[0].pics.length, 2);
  s = await call({ action: "buy", add: m.add.map((b) => b.key) }); s = await call({ action: "buy", add: m.add.map((b) => b.key) });
  assert.equal(s.cards.length, 3); assert.equal(s.buys.length, 0);
  const c = s.cards.find((c) => /Star/.test(c.title)); assert.deepEqual([c.paid, c.player, c.qty], [3550, "Jose Star", 1]);
  s = await call({ action: "photos" }); assert.equal(env.PHOTOS.kv.size, 4); assert.ok(s.cards.find((x) => x.id === c.id).photos.every((u) => /^\/_blob\/[0-9a-f]{32}$/.test(u)));
  await syncBuys(env, 0); assert.equal((await call(null)).cards.length, 3);

  // The list, reloaded with the same card under its own words, doesn't add it again or offer to delete it.
  const list = [{ title: "2026 Bowman Chrome Jose Star Auto", player: "Jose Star", qty: 1, paid: 3000, boughtAt: now, value: 4000 }];
  let n = C.whatsNew([], s.cards); assert.ok(!n.gone.includes(c.id));
  n = C.whatsNew(list, s.cards); assert.deepEqual([n.add.length, n.link.length, n.update.length], [0, 1, 1]);
  s = await call({ action: "load", link: n.link, update: n.update }); assert.equal(s.cards.find((x) => x.id === c.id).value, 4000);
  n = C.whatsNew(list, s.cards); assert.deepEqual([n.add.length, n.link.length, n.update.length, n.same], [0, 0, 0, 1]);

  refunded = true; await syncBuys(env, 0); s = await call(null); m = C.matchBuys(s.cards, s.buys); assert.equal(m.back.length, 2);
  s = await call({ action: "refund", key: c.buyKey, keep: false }); assert.equal(s.cards.length, 2); assert.equal(env.PHOTOS.kv.size, 2);
  s = await call({ action: "refund", key: s.buys[0].key, keep: true }); assert.equal(s.cards.length, 2); assert.equal(s.buys.length, 0);
});

test("the Gmail script needs its key, and sending an order twice changes nothing", async () => {
  const send = async (key, mails) => { const r = await mailPost({ env, request: new Request("https://x/api/buys", { method: "POST", body: JSON.stringify({ key, mails }) }) }); return { status: r.status, ...(await r.json()) }; };
  assert.equal((await send("", [])).status, 401);
  const { mailKey } = await call({ action: "mailKey" }); assert.equal((await call({ action: "mailKey" })).mailKey, mailKey);
  assert.equal((await send("nope", [])).status, 401);
  const html = mail({ cards: [{ set: "2026 Bowman - Chrome Prospect Autographs", name: "#CPA-NG New Guy", price: "$8.00" }], rows: [["Total Charged", "$9.50"]] });
  const r = await send(mailKey, [{ html, at: Date.now() - 5 }, { html: "changed", at: 1 }]); assert.deepEqual([r.status, r.cards, r.unread], [200, 1, [1]]);
  await send(mailKey, [{ html, at: Date.now() }]);
  const s = await call(null); assert.ok(s.bought.mail.on); assert.equal(s.buys.length, 1); assert.equal(s.buys[0].cost, 950);
  assert.equal(C.matchBuys(s.cards, s.buys).add.length, 1);
  const next = (await call({ action: "mailKey", fresh: true })).mailKey; assert.notEqual(next, mailKey); assert.equal((await send(mailKey, [])).status, 401);
});

test("Bowman cards have their own tab, and a sale takes a card off either one", async () => {
  const tab = (title, t) => C.tabOf({ title, tab: t });
  assert.deepEqual([tab("2026 Bowman Chrome Jose Star"), tab("2003 Bowman's Best #12"), tab("Jose Star 1st Auto #CPA-JS"), tab("2024 Topps Jane Doe RC"), tab("Jane Doe", "bowman"), tab("2024 Bowman x auto", "main"), tab("2026 Bowman Chrome Jose Star Auto")], ["main", "main", "bowman", "main", "bowman", "main", "bowman"]);
  env.DB.raw.exec("DELETE FROM owned");
  await call({ action: "load", cards: [{ title: "2024 Chrome Joe Twin Auto", player: "Joe Twin", qty: 2, tab: "bowman" }] });
  let s = await call({ action: "add", title: "2020 Topps Jane Doe RC", tab: "nope" });
  assert.deepEqual(s.cards.map((x) => C.tabOf(x)).sort(), ["bowman", "main"]);
  const at = Date.now() + 1000, m = C.matchSales(s.cards, [{ key: "a", title: "2024 Chrome Joe Twin Auto", soldAt: at, platform: "ebay" }, { key: "b", title: "2020 Topps Jane Doe Rookie", soldAt: at, platform: "collx" }]);
  assert.equal(m.sure.length, 2);
  const c = s.cards.find((c) => c.qty === 2); s = await call({ action: "sold", id: c.id, qty: 1, received: "5", platform: "ebay" });
  assert.deepEqual(s.cards.filter((x) => x.title === c.title).map((x) => x.tab), ["bowman", "bowman"]);
  s = await call({ action: "edit", id: c.id, title: c.title, qty: 1, tab: "main" }); assert.equal(C.tabOf(s.cards.find((x) => x.id === c.id)), "main");
});
