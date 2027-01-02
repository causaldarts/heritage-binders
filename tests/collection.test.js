import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { onRequest } from "../functions/api/owned.js";
import { onRequestPost as consignPost } from "../functions/api/consign/index.js";
import { onRequest as rankerApi } from "../functions/api/ranker.js";
import { makeToken } from "../functions/_lib/auth.js";
import { cdb } from "../functions/_lib/consign.js";
import { unsell } from "../functions/_lib/owned.js";
import * as C from "../site/collection-math.js";
import { csvRows } from "../site/sheet.js";

// Made-up players and prices.
const CSV = `Player,Release,Variation,Auto,Grade,Price Paid,Grading Cost,Est Value,P/L,Status,Purchase Date,Sold Price,Sold Date
Jose Star,2025 Bowman Chrome,Refractor /499,Y,Raw,39.00,,42.50,3.50,purchased,2026-12-25,,
Joe Twin,2024 Bowman,Base,Y,Raw,17.10,,4.29,-12.81,purchased,2026-08-16,,
Joe Twin,2024 Bowman,Base,Y,Raw,11.00,,4.29,-6.71,purchased,2026-05-17,,
Al Mojo,2026 Bowman Chrome,Aqua Mojo /125,Y,Raw,0.00,,9.99,9.99,purchased,2026-12-25,,
Sam Slab,2025 Bowman,Gold Sapphire /50,Y,PSA 9,50.00,20.00,,-10.00,sold,2026-05-26,60.00,2026-05-31`;
const read = (csv) => { const rows = csvRows(csv); return C.cardsFrom(rows, C.guess(rows)); };
const player = (id, n, v, x) => ({ id, n, v, org: "MIL", pos: "SS", ...x });
const ranker = C.readyRanker({ setup: { list: { 1: { adj: 0 } } }, stats: { at: 1, players: [player(1, "José Star", Math.log(30)), player(2, "Joe Twin", Math.log(10)), player(3, "Joe Twin", Math.log(20), { pos: "C" }), player(4, "Al Mojo", Math.log(30))] }, prices: {} });

test("reads the owner's export: columns, names, dates, grading cost, cards already sold", () => {
  const L = read(CSV);
  assert.deepEqual(L.map((c) => c.title), ["2025 Bowman Chrome Jose Star Auto Refractor /499", "2024 Bowman Joe Twin Auto", "2024 Bowman Joe Twin Auto", "2026 Bowman Chrome Al Mojo Auto Aqua Mojo /125", "2025 Bowman Sam Slab Auto Gold Sapphire /50 PSA 9"]);
  assert.equal(L[0].paid, 3900); assert.equal(L[0].value, 4250); assert.equal(new Date(L[0].boughtAt).toISOString().slice(0, 10), "2026-12-25");
  assert.equal(L[3].paid, 0); assert.equal(L[4].paid, 7000); assert.equal(L[4].sale, 6000); assert.ok(L[4].soldAt); assert.ok(!L[0].soldAt);
  assert.equal(C.dateOf("46381"), Date.UTC(2026, 11, 25, 18)); assert.equal(C.dateOf("12/25/26"), Date.UTC(2026, 11, 25, 18));
  const one = C.cardsFrom([["Card Name", "Qty", "Cost"], ["2024 Topps Jane Doe RC", "3", "$9.00"], ["Total", "", "9"]], { head: 0, cols: { title: 0, qty: 1, paid: 2 } }, false);
  assert.deepEqual(one.map((c) => [c.qty, c.paid]), [[3, 300]]);
});

test("prices parallels from the model's base auto, and says why when it can't", () => {
  const v = (title, name = "Jose Star") => C.modelValue({ title, player: name }, ranker);
  assert.equal(v("2025 Bowman Chrome Jose Star Auto").value, 30);
  assert.equal(v("2025 Bowman Chrome Jose Star Auto Refractor /499").value, 48);
  assert.equal(v("2025 Bowman Draft Jose Star Auto Gold /50").value, 438);
  assert.equal(v("2025 Bowman Jose Star Auto Mini-Diamond /100").value, 102);
  const m = v("2026 Bowman Chrome Al Mojo Auto Aqua Mojo /125", "Al Mojo"); assert.equal(m.times, 3); assert.equal(m.like, "blue raywave");
  assert.equal(v("2026 Bowman Chrome Al Mojo Auto Mojo", "Al Mojo").value, 30);
  const t = v("2024 Bowman Joe Twin Auto", "Joe Twin"); assert.equal(t.value, undefined); assert.equal(t.who.length, 2);
  assert.equal(C.modelValue({ title: "2024 Bowman Joe Twin Auto", player: "Joe Twin", who: 3 }, ranker).value, 20);
  assert.match(v("2026 Bowman Some Pitcher Auto", "Some Pitcher").why, /no price for this player/);
  assert.match(v("2025 Topps Chrome Jose Star Auto").why, /Bowman/); assert.match(v("2025 Bowman Chrome Jose Star").why, /autos/);
  assert.equal(C.modelValue({ title: "2025 Bowman Chrome José Star 1st Auto #CPA-JS" }, ranker).value, 30);
});

test("tells one parallel's sale from another's", () => {
  const is = (card, name, title) => C.compare({ title: card, player: name }, title);
  const ref = "2025 Bowman Chrome Jose Star Auto Refractor /499", base = "2025 Bowman Draft Joe Blue Auto";
  assert.equal(is(ref, "Jose Star", "2025 Bowman Chrome José Star 1st Auto Refractor 123/499 #CPA-JS Brewers"), "sure");
  assert.equal(is(ref, "Jose Star", "2025 Bowman Chrome Jose Star 1st Auto #CPA-JS"), "maybe");
  assert.equal(is(ref, "Jose Star", "2025 Bowman Chrome Jose Star 1st Auto Blue Refractor /150"), "");
  assert.equal(is(ref, "Jose Star", "2025 Bowman Chrome Jose Starling 1st Auto Refractor /499"), "");
  assert.equal(is(ref, "Jose Star", "2025 Bowman Chrome Jose Star 1st Auto Refractor /499 PSA 10"), "maybe");
  assert.equal(is(base, "Joe Blue", "2025 Bowman Chrome Draft Joe Blue 1st Auto CPA-JB Red Sox"), "sure");
  assert.equal(is(base, "Joe Blue", "2024 Bowman Draft Joe Blue 1st Auto"), "");
  assert.equal(is(base, "Joe Blue", "2025 Bowman Draft Joe Blue 1st Bowman BDC-12"), "");
  assert.equal(is("2024 Topps Jane Doe RC #12", "", "2024 Topps Jane Doe Rookie #12"), "sure");
});

const call = async (e, body, path = "", token) => {
  const r = await onRequest({ env: e, request: new Request("https://x/api/owned" + path, { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + (token ?? (await makeToken(e))) }, body: body && JSON.stringify(body) }) });
  return { status: r.status, ...(await r.json()) };
};
const ebaySale = (e, id, title, at, sale = 2500, order = "o" + id) => e.DB.raw.prepare("INSERT INTO cs_ebay (item_id, title, state, sale, fees, sold_at, order_id, first_seen, last_seen) VALUES (?, ?, 'sold', ?, 300, ?, ?, 1, 1)").run(id, title, sale, at, order);
const e1 = { DB: d1(), ADMIN_PASSWORD: "pw" };                 // the consignment tables are made once per process, so the tests share a database
async function loaded() {
  const e = e1; await cdb(e); await call(e); for (const t of ["owned", "owned_collx", "owned_skips", "cs_ebay"]) e.DB.raw.exec("DELETE FROM " + t);
  const s = await call(e, { action: "load", cards: C.whatsNew(read(CSV), []).add });
  return { e, s, own: (s) => s.cards.filter((c) => !c.soldAt) };
}

test("only the owner gets in", async () => {
  assert.equal((await call({ DB: d1(), ADMIN_PASSWORD: "pw" }, null, "", "nope")).status, 401);
});

test("a sale takes off one copy; the other stays; putting it back sticks", async () => {
  const { e, own } = await loaded();
  ebaySale(e, "1", "2024 Bowman Joe Twin 1st Chrome Auto #CPA-JT", Date.now() + 1000);
  ebaySale(e, "2", "2024 Bowman Joe Twin 1st Auto", Date.now() - 20 * 864e5);           // before the list was loaded
  ebaySale(e, "3", "2020 Topps Nobody", Date.now() + 1000);
  let s = await call(e, null, "?saved=1"); assert.equal(s.sales.length, 3);
  const m = C.matchSales(own(s), s.sales);
  assert.deepEqual([m.sure.length, m.check.length, m.none.length], [1, 1, 1]);
  s = await call(e, { action: "match", matches: m.sure });
  assert.equal(own(s).length, 3);
  const gone = s.cards.find((c) => c.saleKey === "ebay:1:o1");
  assert.deepEqual([gone.paid, gone.sale, gone.net, gone.platform], [1100, 2500, 2200, "ebay"]);            // first bought, first sold
  s = await call(e, { action: "match", matches: m.sure }); assert.equal(own(s).length, 3);              // twice changes nothing
  s = await call(e, { action: "back", id: gone.id }); assert.equal(own(s).length, 4); assert.ok(!s.sales.some((x) => x.key === "ebay:1:o1"));
  s = await call(e, { action: "skip", key: "ebay:2:o2" }); assert.deepEqual(s.sales.map((x) => x.key), ["ebay:3:o3"]);
});

test("a cancelled sale brings the card back", async () => {
  const { e, own } = await loaded();
  ebaySale(e, "1", "2025 Bowman Chrome Jose Star Refractor Auto /499", Date.now() + 1000);
  let s = await call(e, null, "?saved=1"); s = await call(e, { action: "match", matches: C.matchSales(own(s), s.sales).sure });
  assert.equal(own(s).length, 3); await unsell(e, ["ebay:1:o1"]);
  assert.equal(own(await call(e, null, "?saved=1")).length, 4);
});

test("a CollX order saved as the owner's own comes off, two cards at once, money shared to the cent", async () => {
  const { e, own } = await loaded();
  const r = await consignPost({ env: e, request: new Request("https://x/api/consign", { method: "POST", headers: { authorization: "Bearer " + (await makeToken(e)) }, body: JSON.stringify({ action: "addCollxSales", sales: [{ order: "AB1", friendId: "mine", title: "2024 Bowman Joe Twin Auto; 2025 Bowman Chrome Jose Star Auto Refractor /499", sale: "30.01", received: "27.01", soldAt: "2099-01-01" }] }) }) });
  assert.equal(r.status, 200);
  let s = await call(e, null, "?saved=1"); const m = C.matchSales(own(s), s.sales); assert.equal(m.sure[0].ids.length, 2);
  s = await call(e, { action: "match", matches: m.sure });
  const sold = s.cards.filter((c) => c.platform === "collx"); assert.equal(sold.length, 2);
  assert.equal(sold.reduce((a, c) => a + c.sale, 0), 3001); assert.equal(sold.reduce((a, c) => a + c.net, 0), 2701);
});

test("loading a newer list brings in only what changed", async () => {
  const { e, s, own } = await loaded();
  let n = C.whatsNew(read(CSV), s.cards);
  assert.deepEqual([n.add, n.sell, n.update, n.gone].map((x) => x.length), [0, 0, 0, 0]); assert.equal(n.same, 5);
  const next = CSV.replace("42.50", "55.00").replace("-6.71,purchased,2026-05-17,,", "9,sold,2026-05-17,20.00,2026-12-30").replace(/\nAl Mojo.*/, "") + "\nNew Guy,2026 Bowman,Base,Y,Raw,5,,6,1,purchased,2026-12-31,,";
  n = C.whatsNew(read(next), s.cards);
  assert.deepEqual([n.add, n.sell, n.update, n.gone].map((x) => x.length), [1, 1, 1, 1]);
  const after = await call(e, { action: "load", cards: n.add, sell: n.sell, update: n.update, remove: n.gone });
  assert.equal(own(after).length, 3); assert.equal(after.cards.find((c) => c.player === "Jose Star").value, 5500);
  assert.equal(after.cards.find((c) => c.player === "Joe Twin" && c.soldAt).sale, 2000);
});

test("selling some of several copies leaves the rest", async () => {
  const { e } = await loaded();
  let s = await call(e, { action: "add", title: "2024 Topps Jane Doe RC", qty: 3, paid: "2.50" });
  const c = s.cards.find((c) => c.qty === 3);
  assert.equal((await call(e, { action: "sold", id: c.id, qty: 4, received: "9" })).status, 400);
  s = await call(e, { action: "sold", id: c.id, qty: 2, sale: "10", received: "9", platform: "collx" });
  assert.deepEqual(s.cards.filter((x) => x.title === c.title).map((x) => [x.qty, x.paid, x.net]).sort(), [[1, 250, null], [2, 250, 900]]);
  const r = await rankerApi({ env: e, request: new Request("https://x/api/ranker", { headers: { authorization: "Bearer " + (await makeToken(e)) } }) });
  assert.deepEqual((await r.json()).owned.sort(), ["Al Mojo", "Joe Twin", "Jose Star"]);
});

test("owning a player takes a 1st Bowman auto: not a base card, an insert, a sold card or another product", () => {
  const own = (title, x = {}) => [...C.playersOwned([{ title, player: "Jose Star", ...x }], ranker)];
  for (const t of ["2025 Bowman Chrome Jose Star Auto Refractor /499", "2025 Bowman Draft Jose Star Auto", "2024 Bowman Jose Star Auto Base", "2025 Bowman Chrome Jose Star 1st Auto #CPA-JS", "2025 Chrome Prospect Autographs Jose Star CPA-JS Gold /50"]) assert.deepEqual(own(t), [1], t);
  for (const t of ["2025 Bowman Chrome Jose Star 1st", "2025 Bowman Chrome Jose Star Bowman Spotlights #BS-4", "2025 Bowman Chrome Jose Star Power Chords Auto /25", "2025 Bowman Scouts Top 100 Jose Star Auto", "2025 Bowman Chrome Jose Star Auto #BSA-JS", "2025 Bowman's Best Jose Star Auto", "2025 Topps Chrome Jose Star Auto"]) assert.deepEqual(own(t), [], t);
  assert.deepEqual(own("2025 Bowman Chrome Jose Star Auto", { soldAt: 1 }), []);
  assert.deepEqual(own("2025 Bowman Chrome Jose Star Auto", { checked: 0 }), []);
  // No name in its own field: read from the title. Two players with one name: only the one picked for the card.
  assert.deepEqual(own("2025 Bowman Chrome José Star 1st Auto", { player: "" }), [1]);
  assert.deepEqual(own("2024 Bowman Joe Twin Auto", { player: "Joe Twin" }), []);
  assert.deepEqual(own("2024 Bowman Joe Twin Auto", { player: "Joe Twin", who: 3 }), [3]);
  assert.equal(C.modelValue({ title: "2025 Bowman Chrome Jose Star Power Chords Auto", player: "Jose Star" }, ranker).value, undefined);
  // Every card on the made-up list is a signed Bowman, like the owner's.
  assert.ok(read(CSV).every((c) => C.firstAuto(C.read(c.title, c.player))));
});

test("the Bowman tab: 1st autos only", () => {
  const tab = (title, x = {}, rk) => C.tabOf({ title, player: "Jose Star", ...x }, rk);
  assert.equal(tab("2025 Bowman Chrome Jose Star Refractor Auto"), "bowman");
  for (const t of ["2025 Bowman Chrome Jose Star 1st", "2025 Bowman Jose Star #BP-12", "2025 Bowman Chrome Jose Star Power Chords Auto", "2025 Bowman's Best Jose Star Auto"]) assert.equal(tab(t), "main", t);
  // A list loaded as Bowman leaves its unsigned cards out; a card moved by hand stays.
  assert.equal(tab("2025 Bowman Chrome Jose Star", { tab: "bowman", src: "x" }), "main"); assert.equal(tab("2025 Chrome Jose Star Auto", { tab: "bowman", src: "x" }), "bowman");
  assert.equal(tab("Jose Star", { tab: "bowman" }), "bowman"); assert.equal(tab("2025 Bowman Jose Star Auto", { tab: "main" }), "main");
  // An auto from after the year of the player's 1st one.
  const rk = C.readyRanker({ setup: { list: {} }, stats: { at: 1, players: [{ id: 9, n: "Jose Star", v: 1, b: 2024 }] } });
  assert.equal(tab("2024 Bowman Chrome Jose Star Auto", {}, rk), "bowman"); assert.equal(tab("2026 Bowman Chrome Jose Star Auto", {}, rk), "main");
  assert.equal(C.playersOwned([{ title: "2026 Bowman Chrome Jose Star Auto", player: "Jose Star" }], rk).size, 0);
});

test("snack parallels, packfractors and black & white cards aren't plain colors", () => {
  const label = (t) => C.parallelOf(C.read("2026 Bowman Chrome Jose Star Auto " + t, "Jose Star"));
  assert.equal(label("Gum Ball /5"), "bubblegum"); assert.equal(label("Pop Corn /5"), "popcorn");
  assert.equal(label("Black & White Shimmer"), "blackwhite shimmer"); assert.equal(label("B&W Shimmer"), "blackwhite shimmer"); assert.equal(label("Packfractor /89"), "packfractor");
  assert.equal(label("Black /10"), "black"); assert.equal(label("Red /5"), "red");
  assert.equal(C.modelValue({ title: "2026 Bowman Jose Star Auto Pop Corn /5", player: "Jose Star" }, ranker).times, 27.4);
});

test("works out color rates per year and release from sold listings, and prices with them", () => {
  const day = (n) => new Date(Date.UTC(2026, 11, n)).toISOString();
  const pool = (name, base, x, more = []) => ({ name, sales: [[`2024 Bowman Chrome ${name} 1st Auto #CPA-XX`, base], [`2024 Bowman Chrome ${name} 1st Auto`, base], [`2024 Bowman Chrome ${name} Gold Auto /50`, base * x], ...more].map(([title, price], i) => ({ title, price, date: day(i + 1) })) });
  const A = pool("Al One", 10, 8, [["2024 Bowman Chrome Al One Gold Auto /50 PSA 10", 900], ["2024 Bowman Chrome Al One Gold Auto /50 lot", 900], ["2024 Bowman Chrome Somebody Else Gold Auto /50", 900], ["2024 Bowman Chrome Al One Purple Auto /250", 20]]);
  const sets = C.measure([A, pool("Bo Two", 20, 9), pool("Cy Three", 30, 10)]);
  assert.deepEqual(sets, { "2024|0": { gold: [9, 3, 3] } });
  assert.deepEqual(C.measure([A, pool("Bo Two", 20, 9)]), {}, "two players aren't enough");
  assert.deepEqual(C.measure([pool("Al One", 3, 8), pool("Bo Two", 3, 9), pool("Cy Three", 3, 10)]), {}, "bases under $5 are left out");
  const rk = { ...ranker, rates: { at: 1, sets } }, v = (t) => C.modelValue({ title: t, player: "Jose Star" }, rk);
  assert.equal(v("2024 Bowman Chrome Jose Star Auto Gold /50").value, 270);
  assert.equal(v("2025 Bowman Chrome Jose Star Auto Gold /50").times, 11.8, "another year keeps the list's rate");
  assert.equal(v("2024 Bowman Chrome Jose Star Auto Red /5").times, 56.9, "one measured color isn't enough to move the rest");
  const four = { sets: { "2024|0": { gold: [5.9, 3, 3], green: [2.05, 3, 3], yellow: [2.9, 3, 3], blue: [2.3, 3, 3] } } };
  assert.deepEqual(C.timesFor("orange", 2024, 1, four), { x: 10.1, from: "near" });
  assert.equal(C.timesFor("packfractor", 2024, 1, four), null);
  assert.equal(C.ladder(10, 2024, four).find(([n]) => n === "Gold")[2][1], 59); assert.equal(C.ladder(10).find(([n]) => n === "Gold")[2][1], 118);
});

test("a CPA number on a Topps card isn't a Bowman auto", () => {
  const lind = "2012 Topps Tier One - Crowd Pleaser Autographs #CPA-AL Adam Lind #/399";
  assert.equal(C.tabOf({ title: lind, player: "Adam Lind" }), "main"); assert.equal(C.firstAuto(C.read("2012 Tier One #CPA-AL Adam Lind", "Adam Lind")), false);
  for (const t of ["2025 #CPA-JS Jose Star", "2025 Draft #CDA-JS Jose Star", "2025 Topps Bowman Chrome #CPA-JS Jose Star"]) assert.equal(C.tabOf({ title: t, player: "Jose Star" }), "bowman", t);
  assert.equal(C.tabOf({ title: lind, player: "Adam Lind", tab: "bowman" }), "bowman");   // put there by hand
});
