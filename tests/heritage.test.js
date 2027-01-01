// node --test tests/*.test.js : the public checklist, binder and player pages (eBay and the database are faked)
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { d1 } from "./_d1.js";
import { putDoc } from "../functions/_lib/auth.js";
import { FACTS, YEARS, parseSet, ranges, heritageCard } from "../functions/_lib/heritage.js";
import { onRequestGet as yearPage } from "../functions/heritage/[year].js";
import { onRequestGet as hub } from "../functions/checklists.js";
import { onRequestGet as heritageSale } from "../functions/api/heritage-sale.js";
import { onRequestGet as shopPage, playerIn, setIn, groups } from "../functions/shop/[slug].js";
import { onRequestGet as sitemap } from "../functions/sitemap.xml.js";

const site = new URL("../site/", import.meta.url);
const ASSETS = { fetch: async (u) => new Response(await readFile(new URL("." + new URL(u).pathname, site))) };
const setFile = async (y) => parseSet(await readFile(new URL(`sets/${y}.js`, site), "utf8"));
const TITLES = ["2026 Topps Heritage #310 Bryce Eldridge", "2026 Topps Heritage #310 Carson Beck Chrome Light Blue Sparkle Refractor", "2026 Topps Heritage #322 Fernando Tatis Jr. Dark Green",
  "2026 Topps Holiday #H73b Jac Caglianone : Holiday variation", "2026 Topps Heritage #20 Jac Caglianone Chrome", "James Wood 2022 Bowman - Chrome Prospects #BCP-108", "2025 Topps Chrome Platinum #367 James Wood", "2026 Topps Now #5 James Wood <b>"];
async function ctx(params = {}, path = "/") {
  const env = { DB: d1(), ASSETS, EBAY_CLIENT_ID: "x", EBAY_CLIENT_SECRET: "y" };
  await putDoc(env, "shop/listings", { at: Date.now(), items: TITLES.map((title, i) => ({ id: "10000" + i, title, url: "https://www.ebay.com/itm/" + i, image: "https://i.ebayimg.com/" + i + ".jpg", price: i + 1, auction: i === 1 })) });
  return { env, params, request: new Request("https://x.test" + path), waitUntil() {} };
}

test("the printed facts match the checklist files", async () => {
  for (const y of YEARS) {
    const { cards } = await setFile(y);
    assert.deepEqual(FACTS[y], [cards.length, cards.filter((c) => c[3]).length, cards.filter((c) => c[4]).length, cards.at(-1)[0]], String(y));
  }
  assert.equal(ranges([1, 2, 3, 7, 9, 10]), "#1-3, 7, 9-10");
  assert.equal(ranges([1, 3, 5], 2), "");
});

test("a shop title is matched to its checklist card by number and name", async () => {
  const s = new Map([[2026, (await setFile(2026)).cards], [2025, (await setFile(2025)).cards]]), m = (t) => heritageCard(t, (y) => s.get(y));
  assert.deepEqual(m("2026 Topps Heritage #310 Bryce Eldridge"), { y: 2026, n: 310, name: "Bryce Eldridge", kind: "" });
  assert.equal(m("2026 Topps Heritage #322 Fernando Tatis Jr. Dark Green").kind, "Dark Green");
  assert.equal(m("2025 Topps Heritage - Max Fried #244 Dark Green Border - PACK FRESH").kind, "Dark Green Border");
  assert.equal(m("2026 Topps Heritage #239 Jared Goff Dark Yellow Border"), null);   // Heritage football
  assert.equal(m("2025 Topps Heritage #H25-25 Bryce Harper Heritage 25th Anniversary"), null);
  assert.equal(m("2026 Topps Heritage #ROA-JCJ Jazz Chisholm Jr. Real One Autographs"), null);
  assert.equal(m("2026 Topps Heritage Bryce Eldridge Chrome #/25"), null);
  assert.equal(m("2026 Topps Chrome #310 Bryce Eldridge"), null);
});

test("/heritage/2024 lists every card, and ?binder is still the share link", async () => {
  for (const y of [2001, 2012, 2024]) {
    const html = await (await yearPage(await ctx({ year: String(y) }, "/heritage/" + y))).text();
    assert.equal(html.match(/<li data-n=/g).length, FACTS[y][0]);
    assert.ok(!html.includes("location.replace") && !html.includes("noindex"));
  }
  const share = await (await yearPage(await ctx({ year: "2024" }, "/heritage/2024?binder"))).text();
  assert.match(share, /location\.replace\("\/heritage#y2024"\)/);
  for (const year of ["1999", "2027", "abcd"]) assert.equal((await yearPage(await ctx({ year }, "/heritage/" + year))).status, 404);
  assert.equal((await hub().text()).match(/href="\/heritage\/\d{4}"/g).length, 26);
});

test("Heritage cards in the shop, for the visitor's binder", async () => {
  const { items } = await (await heritageSale(await ctx())).json();
  assert.deepEqual(items.map((i) => [i.y, i.n, i.kind, i.price]), [[2026, 310, "", 1], [2026, 322, "Dark Green", 3]]);
});

test("players and sets are read from titles", () => {
  for (const [t, p] of [["2026 Topps Holiday #H76b Elly De La Cruz : Holiday", "Elly De La Cruz"], ["2025 Topps Resurgence #32 Amon-Ra St. Brown Refractor", "Amon-Ra St. Brown"], ["2024 Panini Prizm #16 Michael Penix Jr. Fireworks", "Michael Penix Jr."],
    ["2026 Bowman #BCP-244 Jesús Made Prospects Mojo", "Jesús Made"], ["2026 Topps Chrome Marvel #104 Arcade", ""], ["2026 Topps Heritage #ROA-JCJ Jazz Chisholm Jr. Real One", "Jazz Chisholm Jr."], ["2026 Topps Chrome #D-3 Zachariah Branch Destiny", "Zachariah Branch"], ["2025 Bowman - Jackson Jobe #50 Etched in Glass", ""]]) assert.equal(playerIn(t), p, t);
  assert.equal(setIn("2025-26 Topps Chrome #253 VJ Edgecombe X-Fractor"), "2025-26 Topps Chrome");
  assert.equal(setIn("2025 Topps Heritage - Max Fried #244 Dark Green"), "2025 Topps Heritage");
  const { players, sets } = groups(TITLES.map((title) => ({ title })));
  assert.deepEqual(players.map((p) => [p.slug, p.items.length]), [["james-wood", 3], ["jac-caglianone", 2]]);
  assert.deepEqual(sets.map((s) => s.slug), ["2026-topps-heritage"]);
});

test("/shop/<player> shows their cards, escapes titles, and says so when there are none", async () => {
  const r = await shopPage(await ctx({ slug: "james-wood" })), html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /<title>James Wood cards for sale/);
  assert.ok(html.includes("James Wood &lt;b&gt;") && !html.includes("Wood <b>"));
  const none = await shopPage(await ctx({ slug: "nobody-here" })), text = await none.text();
  assert.equal(none.status, 404);
  assert.match(text, /noindex/);
  assert.ok(!/nobody here/i.test(text));
  const down = await ctx({ slug: "james-wood" }); await putDoc(down.env, "shop/listings", { at: Date.now(), items: [] });
  assert.equal((await shopPage(down)).status, 503);
  assert.match(await (await shopPage(await ctx({ slug: "players" }))).text(), /href="\/shop\/jac-caglianone"/);
  const map = await (await sitemap(await ctx())).text();
  assert.ok(map.includes("/heritage/2001<") && map.includes("/shop/james-wood<") && map.includes("/checklists<"));
});

test("the eBay search drops what sellers leave out", async () => {
  await import("../site/ebay-find.js");
  const q = (...a) => new URL(globalThis.ggFind(...a)).searchParams.get("_nkw");
  assert.equal(q(2024, 1, "Ronald Acuña Jr. (70th Steal)"), "2024 Topps Heritage Ronald Acuna 1");
  assert.equal(q(2012, 1, "Jose Reyes/Ryan Braun/Matt Kemp"), "2012 Topps Heritage Reyes Braun 1");
  assert.equal(q(2026, 5, "Ryan O'Hearn"), "2026 Topps Heritage Ryan O'Hearn 5");
});
