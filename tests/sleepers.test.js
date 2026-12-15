// node --test tests/  (no eBay keys needed: eBay is faked)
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
  // The typo search keeps the right last name and ORs the misspelled first names.
  assert.ok(seen.some((p) => /^young \(micheal, /.test(p.q || "")));
  assert.ok(seen.every((p) => !p.aspect_filter || p.aspect_filter.startsWith("categoryId:261328,")));
});

test("several players in the plain search are merged and tagged", async () => {
  fakeEbay((p) => ({ itemSummaries: (p.q || "").startsWith("Jackson") ? [item(10, "Jackson Chorio Bowman Chrome")] : [item(11, "Michael Young Bowman")], total: 1 }));
  const r = await searchBoxes(env, { player: "Michael Young, Jackson Chourio", sport: "Baseball", sort: "ending", exclude: "" });
  assert.equal(r.items.length, 2);
  assert.ok(r.items.find((x) => x.title.includes("Chorio")).finds.length);
});
