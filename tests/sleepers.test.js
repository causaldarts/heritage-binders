// node --test tests/*.test.js  (no eBay keys needed: eBay is faked)
import test from "node:test";
import assert from "node:assert/strict";
import { typoVariants, nameTypos, hobbyTypos, nameJoined } from "../functions/_lib/typos.js";
import { sleeperSearch } from "../functions/_lib/sleepers.js";
import { searchBoxes, isNumbered } from "../functions/_lib/ebay.js";

test("misspellings of a name", () => {
  const v = typoVariants("Michael");
  for (const w of ["micheal", "michal", "micahel", "mikhael"]) assert.ok(v.includes(w), w);
  assert.ok(!v.includes("michael"));
  assert.ok(typoVariants("Young").includes("yung"));
  assert.ok(typoVariants("Chourio").includes("chorio"));
});

test("name typos in titles", () => {
  assert.deepEqual(nameTypos("2024 Bowman Chrome Micheal Young 1st Auto", "Michael Young"), [{ wrong: "micheal", right: "michael" }]);
  assert.deepEqual(nameTypos("Michael Young 1st Auto", "Michael Young"), []);
  assert.deepEqual(nameTypos("Michael Long auto", "Michael Young"), []);   // a different player
  assert.deepEqual(nameTypos("Eric Yung auto", "Michael Young"), []);      // first name doesn't match
  assert.ok(nameJoined("MichaelYoung bowman 1st", "Michael Young"));
});

test("hobby word typos", () => {
  const t = hobbyTypos("Bowmen Chrom Refactor Autograpgh Riley Greene Gold");
  assert.deepEqual(t.map((x) => x.wrong).sort(), ["autograpgh", "bowmen", "chrom", "refactor"]);
  assert.deepEqual(hobbyTypos("2024 Bowman Chrome Prospects Refractor Autographs Rookies"), []);
});

test("numbered", () => {
  assert.ok(isNumbered("Gold Refractor /50"));
  assert.ok(!isNumbered("2024 Topps Chrome base /2024"));
});

const item = (id, title, extra = {}) => ({ itemId: "v1|" + id + "|0", title, itemWebUrl: "https://ebay.com/itm/" + id, buyingOptions: ["AUCTION"],
  currentBidPrice: { value: "5.00", currency: "USD" }, image: { imageUrl: "https://i.ebayimg.com/x/s-l225.jpg" }, itemEndDate: "2026-12-16T01:00:00Z", ...extra });

function fakeEbay(handler) {
  const seen = [];
  globalThis.fetch = async (url) => {
    url = String(url);
    if (url.includes("/oauth2/token")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    const u = new URL(url);
    const p = Object.fromEntries(u.searchParams);
    seen.push(p);
    return new Response(JSON.stringify(handler(p)));
  };
  return seen;
}
const env = { EBAY_CLIENT_ID: "a", EBAY_CLIENT_SECRET: "b" };

test("sleepers finds typos, missing names and hidden autos, and drops clean listings", async () => {
  const seen = fakeEbay((p) => {
    const q = p.q || "", af = p.aspect_filter || "";
    if (p.fieldgroups) return { refinement: { aspectDistributions: [{ localizedAspectName: "Player/Athlete", aspectValueDistributions: [
      { localizedAspectValue: "Michael Young" }, { localizedAspectValue: "Micheal Youngg" }, { localizedAspectValue: "Eric Young" }] }] } };
    if (q.startsWith("young (")) return { itemSummaries: [item(1, "2024 Bowman Chrome Micheal Young 1st Auto"), item(2, "Michael Young Bowman Chrome")] };
    if (af.includes("Micheal Youngg")) return { itemSummaries: [item(6, "Micheal Youngg Bowman 1st")] };
    if (af.includes("Player/Athlete:{Michael Young}")) return { itemSummaries: [item(3, "2024 Bowman Chrome 1st Auto Rangers Prospect"), item(2, "Michael Young Bowman Chrome")] };
    if (af.includes("Autographed:{Yes}")) return { itemSummaries: [item(4, "Michael Young 2024 Bowman Chrome Blue /150"), item(5, "Michael Young Bowman Chrome Auto")] };
    if (q.includes("bowmen,")) return { itemSummaries: [item(7, "Michael Young Bowmen Chrome 1st")] };
    return { itemSummaries: [] };
  });
  const r = await sleeperSearch(env, { player: "michael young", kw: "bowman", sport: "Baseball", type: "auction", sort: "ending", exclude: "" });
  const byId = Object.fromEntries(r.items.map((x) => [x.id.split("|")[1], x.finds.map((f) => f.text)]));
  assert.deepEqual(Object.keys(byId).sort(), ["1", "3", "4", "6", "7"]);
  assert.match(byId[1][0], /micheal/);
  assert.deepEqual(byId[3], ["Player name not in title"]);
  assert.deepEqual(byId[4], ["Auto not in title"]);
  assert.match(byId[7][0], /bowmen/);
  assert.ok(r.items.every((x) => typeof x.glove === "number" && typeof x.fit === "number"));
  // The typo search keeps the right last name and ORs the misspelled first names.
  assert.ok(seen.some((p) => /^young \(micheal, /.test(p.q || "")));
  assert.ok(seen.every((p) => !p.aspect_filter || p.aspect_filter.startsWith("categoryId:261328,")));
});

test("several players in the plain search are merged and tagged", async () => {
  fakeEbay((p) => ({ itemSummaries: /jackson/i.test(p.q || "") ? [item(10, "Jackson Chorio Bowman Chrome")] : [item(11, "Michael Young Bowman")], total: 1 }));
  const r = await searchBoxes(env, { player: "Michael Young, Jackson Chourio", sport: "Baseball", sort: "ending", exclude: "" });
  assert.equal(r.items.length, 2);
  assert.ok(r.items.find((x) => x.title.includes("Chorio")).finds.length);
});

import { fitScore, broadQuery, narrowKeep } from "../functions/_lib/fit.js";

test("fit score", () => {
  const ask = { player: "Michael Young", want: ["2024", "Bowman Chrome", "1st"], auto: "yes" };
  const best = fitScore("2024 Bowman Chrome Michael Young 1st Auto Rangers", ask);
  const typo = fitScore("2024 Bowman Chrome Micheal Young 1st Auto", ask);
  const thin = fitScore("Michael Young Topps card", ask);
  const lot = fitScore("2024 Bowman Chrome Michael Young 1st Auto lot of 3", ask);
  assert.equal(best.fit, 100);
  assert.ok(typo.fit < 100 && typo.fit > 85, String(typo.fit));
  assert.ok(thin.fit < 70, String(thin.fit));
  assert.ok(lot.fit <= 70, String(lot.fit));
  assert.match(thin.fitWhy.join(" "), /Missing: 2024, bowman, chrome, 1st/);
});

test("broad and narrow nets", () => {
  const q = broadQuery("Michael Young", "2024 bowman 1st");
  assert.match(q, /^\(michael, micheal, .*\) \(young, yong, yung.*\) 2024 \(bowman, .*\) 1st$/);
  assert.ok(narrowKeep("2024 Bowman Michael Young 1st", "Michael Young", ["2024 Bowman", "1st"]));
  assert.ok(!narrowKeep("2024 Bowman Micheal Young 1st", "Michael Young", ["2024 Bowman", "1st"]));
});

test("narrow plain search drops loose matches; broad sends the OR query", async () => {
  const seen = fakeEbay(() => ({ itemSummaries: [item(20, "Michael Young Bowman Chrome 1st"), item(21, "Micheal Young Bowman Chrome 1st"), item(22, "Bowman Chrome 1st lot")], total: 3 }));
  const narrow = await searchBoxes(env, { player: "Michael Young", set: "Bowman Chrome", first: "yes", net: "narrow", sort: "fit", exclude: "" });
  assert.deepEqual(narrow.items.map((x) => x.id), ["v1|20|0"]);
  assert.equal(seen.at(-1).q, "Michael Young Bowman Chrome 1st");
  assert.equal(seen.at(-1).sort, undefined);           // best fit: eBay best match, sorted here
  const broad = await searchBoxes(env, { player: "Michael Young", set: "Bowman Chrome", first: "yes", net: "broad", sort: "fit", exclude: "" });
  assert.match(seen.at(-1).q, /\(michael, micheal/);
  assert.deepEqual(broad.items.map((x) => x.id), ["v1|20|0", "v1|21|0", "v1|22|0"]);
  assert.ok(broad.items[0].fit > broad.items[1].fit && broad.items[1].fit > broad.items[2].fit);
});

import { gloveScore, numberedTo } from "../functions/_lib/fit.js";
test("glove score", () => {
  assert.equal(gloveScore("2024 Topps Michael Young Rangers Rookie Patch Auto Game Used").glove, 100);
  assert.equal(gloveScore("2024 Bowman Chrome Michael Young RPA game-used").glove, 100);
  assert.equal(gloveScore("2024 Bowman Chrome Michael Young 1st Auto").glove, 60);
  assert.equal(gloveScore("2024 Bowman Chrome Michael Young 1st Auto Orange Refractor /25 PSA 10").glove, 90);
  assert.equal(gloveScore("2024 Bowman Chrome Michael Young 1st", [{ text: "Auto not in title" }]).glove, 60);
  assert.equal(gloveScore("2024 Topps Michael Young base").glove, 0);
  assert.equal(numberedTo("Gold /50"), 50);
  assert.equal(numberedTo("2024 /2024 sticker"), 0);
  assert.equal(numberedTo("Superfractor"), 1);
});

test("memorabilia: game worn beats player worn beats napkin", () => {
  const g = (t) => gloveScore(t).glove;
  assert.equal(g("Michael Young Rookie Patch Auto Game Worn"), 100);
  assert.equal(g("Michael Young Rookie Patch Auto Player Worn"), 92);
  assert.equal(g("Michael Young Rookie Patch Auto"), 85);
  assert.equal(g("Michael Young Rookie Patch Auto Event Worn"), 85);
  assert.equal(g("Michael Young Jersey Relic Game-Used"), 35);
  assert.equal(g("Michael Young Jersey Relic not game used"), 20);
  assert.match(gloveScore("Michael Young Jersey Relic").gloveWhy.join(), /Napkin/);
});

import { autoKind } from "../functions/_lib/fit.js";
test("on-card autos beat sticker autos", () => {
  const g = (t, o) => gloveScore(t, [], o).glove;
  assert.ok(g("Michael Young RC Auto on-card") > g("Michael Young RC Auto sticker"));
  assert.equal(autoKind("2024 Panini Prizm Rookie Auto").label, "Sticker auto (usual for this set)");
  assert.equal(autoKind("2024 Bowman Chrome Prospect Auto CPA-MY").pts, 35);
  assert.equal(autoKind("Michael Young Auto", "Hard Signed").label, "On-card auto");
  assert.equal(autoKind("Michael Young Auto", "Sticker").label, "Sticker auto");
  assert.equal(autoKind("Michael Young Topps Auto").label, "Auto");
});

test("eBay's Autograph Format marks on-card listings in the plain search", async () => {
  const seen = fakeEbay((p) => {
    if ((p.aspect_filter || "").includes("Autograph Format:{Hard Signed}")) return { itemSummaries: [item(30, "Michael Young Topps RC Auto")] };
    if ((p.aspect_filter || "").includes("Autograph Format")) return { itemSummaries: [item(31, "Michael Young Topps RC Auto")] };
    return { itemSummaries: [item(30, "Michael Young Topps RC Auto"), item(31, "Michael Young Topps RC Auto")], total: 2,
      refinement: { aspectDistributions: [{ localizedAspectName: "Autograph Format", aspectValueDistributions: [{ localizedAspectValue: "Hard Signed" }, { localizedAspectValue: "Sticker" }] }] } };
  });
  const r = await searchBoxes(env, { player: "Michael Young", net: "narrow", sort: "glove", exclude: "" });
  const [a, b] = r.items;
  assert.equal(a.id, "v1|30|0");
  assert.match(a.gloveWhy.join(), /On-card/);
  assert.match(b.gloveWhy.join(), /Sticker/);
  assert.equal(seen.length, 3);
});

test("ending soonest with bids drops no-bid listings and reads 200 at a time", async () => {
  const seen = fakeEbay(() => ({ itemSummaries: [
    item(20, "Michael Young Bowman Chrome", { bidCount: 0, itemEndDate: "2026-12-21T06:00:00Z" }),
    item(21, "Michael Young Bowman Chrome Auto", { bidCount: 4, itemEndDate: "2026-12-21T06:05:00Z" }),
    item(22, "Michael Young Bowman", { itemEndDate: "2026-12-21T06:10:00Z" }),
  ], total: 3, next: "x" }));
  const r = await searchBoxes(env, { player: "Michael Young", sort: "bids", exclude: "" });
  assert.deepEqual(r.items.map((x) => x.bids), [4]);
  assert.equal(r.withBids, true);
  assert.equal(r.next, 200);
  assert.ok(seen.some((p) => p.limit === "200" && p.sort === "endingSoonest"));
});

test("a near-miss name that is another real player isn't called a misspelling", async () => {
  const handler = (p) => p.fieldgroups === "ASPECT_REFINEMENTS" ? { refinement: { aspectDistributions: [{ localizedAspectName: "Player/Athlete", aspectValueDistributions: [
    { localizedAspectValue: "Jackson Chourio" }, { localizedAspectValue: "Jaison Chourio" }] }] } }
    : { itemSummaries: [item(1, "2024 Bowman Chrome Jaison Chourio 1st"), item(2, "2024 Bowman Chrome Jakson Chourio 1st"), item(3, "Jackson & Jaison Chourio dual")] };
  const seen = fakeEbay(handler), ebay = globalThis.fetch;
  globalThis.fetch = async (url) => String(url).includes("statsapi.mlb.com")
    ? new Response(JSON.stringify({ people: [{ fullName: "Jaison Chourio" }] })) : ebay(url);
  const r = await sleeperSearch(env, { player: "Jackson Chourio", sport: "Baseball", kw: "real-name test" });
  assert.deepEqual(r.items.filter((x) => x.finds.some((f) => f.kind === "typo")).map((x) => x.title), ["2024 Bowman Chrome Jakson Chourio 1st"]);
  assert.ok(!seen.some((p) => (p.aspect_filter || "").includes("Jaison")));
  const s = await searchBoxes(env, { player: "Jackson Chourio", net: "broad" });
  assert.deepEqual(s.items.map((x) => x.finds.length), [0, 1, 0]);
});

test("auctions are searched with shipping: eBay is told a place, and the top price and low-to-high order count it", async () => {
  const real = globalThis.fetch, asked = [];
  const one = (n, bid, ship, type) => ({ ...item(n, "2024 Bowman Chrome Michael Young 1st Auto " + n), buyingOptions: ["AUCTION"], currentBidPrice: { value: String(bid), currency: "USD" },
    shippingOptions: [{ shippingCostType: type, ...(ship == null ? {} : { shippingCost: { value: String(ship) } }) }] });
  fakeEbay(() => ({ itemSummaries: [one(31, 45, 9.99, "FIXED"), one(32, 40, 4.5, "CALCULATED"), one(33, 30, 0, "FREE"), one(34, 41, null, "CALCULATED")], total: 4 }));
  const fake = globalThis.fetch;
  globalThis.fetch = (u, o) => { if (String(u).includes("/item_summary/search")) asked.push(o?.headers?.["X-EBAY-C-ENDUSERCTX"]); return fake(u, o); };
  try {
    const r = await searchBoxes(env, { player: "Michael Young, Nobody Else", sort: "low", max: "50", net: "narrow", exclude: "" });
    assert.match(decodeURIComponent(asked[0]), /contextualLocation=country=US,zip=\d{5}/);
    assert.deepEqual(r.items.map((x) => x.id.split("|")[1]), ["33", "34", "32"]);   // 45 + 9.99 is over 50
    assert.equal(r.items[2].shipping, 4.5);
  } finally { globalThis.fetch = real; }
});
