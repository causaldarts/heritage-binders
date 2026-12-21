// node --test tests/*.test.js  (eBay and SportsCardsPro are faked; no keys needed)
import test from "node:test";
import assert from "node:assert/strict";
import { onRequestGet, itemNumberFrom, fitOf, cleanTitle } from "../functions/api/grade.js";
import { makeToken } from "../functions/_lib/auth.js";

// A tiny in-memory stand-in for the D1 "docs" table.
function fakeDb() {
  const docs = new Map();
  return {
    prepare(sql) {
      let args = [];
      const st = {
        bind: (...a) => { args = a; return st; },
        run: async () => { if (/^INSERT INTO docs/.test(sql)) docs.set(args[0], args[1]); return {}; },
        first: async () => (/FROM docs/.test(sql) && docs.has(args[0]) ? { v: docs.get(args[0]) } : null),
        all: async () => ({ results: [] }),
      };
      return st;
    },
  };
}

const SAMPSON = { id: 111, "product-name": "Dylan Sampson #308", "console-name": "Football Cards 2025 Topps Chrome",
  "loose-price": 700, "graded-price": 2000, "new-price": 900, "manual-only-price": 6200, "bgs-10-price": 8000, "sales-volume": 140 };
const OTHER = { id: 222, "product-name": "Dylan Sampson #308 [Refractor]", "console-name": "Football Cards 2025 Topps Chrome", "loose-price": 1500 };
const WRONG = { id: 333, "product-name": "Dylan Sampson #45", "console-name": "Football Cards 2025 Topps Chrome", "loose-price": 300 };

function fakeNet(calls) {
  return async (url, opt = {}) => {
    url = String(url); calls.push(url);
    const ok = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
    if (url.includes("/identity/v1/oauth2/token")) return ok({ access_token: "ebay", expires_in: 7200 });
    if (url.includes("get_item_by_legacy_id")) return ok({
      title: "2025 Topps Chrome Dylan Sampson RC #308 🔥", itemWebUrl: "https://www.ebay.com/itm/123456789012", price: { value: "4.50" },
      localizedAspects: [{ name: "Season", value: "2025" }, { name: "Set", value: "Topps Chrome" }, { name: "Player/Athlete", value: "Dylan Sampson" },
        { name: "Card Number", value: "308" }, { name: "Parallel/Variety", value: "Base" }] });
    if (url.startsWith("https://ebay.us/")) return new Response(null, { status: 301, headers: { location: "https://www.ebay.com/itm/987654321098?_trkparms=x" } });
    if (url.includes("sportscardspro.com/api/products")) return ok({ status: "success", products: [WRONG, OTHER, SAMPSON] });
    if (url.includes("sportscardspro.com/api/product")) return ok({ status: "success", ...OTHER });
    if (url.includes("/item_summary/search")) return ok({ itemSummaries: [
      { title: "2025 Topps Chrome Dylan Sampson #308", price: { value: "6.00" }, buyingOptions: ["FIXED_PRICE"] },
      { title: "2025 Topps Chrome Dylan Sampson #308 PSA 10", price: { value: "70.00" }, buyingOptions: ["FIXED_PRICE"] },
    ] });
    return ok({}, 404);
  };
}
async function call(env, qs, token) {
  const request = new Request("https://gavelandglove.com/api/grade?" + qs, { headers: token ? { authorization: "Bearer " + token } : {} });
  const r = await onRequestGet({ request, env });
  return { status: r.status, body: await r.json() };
}
const baseEnv = () => ({ ADMIN_PASSWORD: "pw", EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "s", SPORTSCARDSPRO_TOKEN: "scp-secret", DB: fakeDb() });

test("eBay link formats", async () => {
  const calls = []; globalThis.fetch = fakeNet(calls);
  assert.equal(await itemNumberFrom("https://www.ebay.com/itm/123456789012"), "123456789012");
  assert.equal(await itemNumberFrom("https://www.ebay.com/itm/2025-topps-chrome-sampson/123456789012?hash=x"), "123456789012");
  assert.equal(await itemNumberFrom("https://ebay.us/m/abc"), "987654321098");
  assert.equal(await itemNumberFrom("2025 Topps Chrome Sampson"), null);
  assert.equal(await itemNumberFrom("https://evil.example/itm/123456789012"), null);
});

test("card matching prefers the right number", () => {
  const q = "2025 Topps Chrome Dylan Sampson #308";
  assert.ok(fitOf(q, SAMPSON) > fitOf(q, WRONG));
  assert.equal(cleanTitle("2025 Topps Chrome Dylan Sampson RC #308 PSA 10 GEM MINT"), "2025 Topps Chrome Dylan Sampson #308");
});

test("needs a sign-in", async () => {
  const calls = []; globalThis.fetch = fakeNet(calls);
  const r = await call(baseEnv(), "q=x+y", null);
  assert.equal(r.status, 401);
  assert.equal(calls.length, 0);
});

test("eBay link -> SportsCardsPro sold prices and purchase price", async () => {
  const env = baseEnv(), calls = []; globalThis.fetch = fakeNet(calls);
  const r = await call(env, "q=" + encodeURIComponent("https://www.ebay.com/itm/123456789012"), await makeToken(env));
  assert.equal(r.status, 200);
  const b = r.body;
  assert.equal(b.query, "2025 Topps Chrome Dylan Sampson #308");
  assert.equal(b.listing.price, 4.5);
  assert.equal(b.card.id, "111");
  assert.deepEqual(b.prices, { raw: 7, psa10: 62, psa9: 20, psa8: 9, bgs10: 80, sgc10: null });
  assert.equal(b.volume, 140);
  assert.deepEqual(b.alternatives.map((a) => a.id), ["222", "333"]);
  // The SportsCardsPro token goes only to SportsCardsPro and never comes back in the reply.
  for (const u of calls.filter((u) => u.includes("scp-secret"))) assert.ok(u.startsWith("https://www.sportscardspro.com/api/"));
  assert.ok(!JSON.stringify(b).includes("scp-secret"));
  const n = calls.length;
  await call(env, "q=" + encodeURIComponent("https://www.ebay.com/itm/123456789012"), await makeToken(env));
  assert.equal(calls.length, n);   // answered from storage
});

test("picking another match by id", async () => {
  const env = baseEnv(), calls = []; globalThis.fetch = fakeNet(calls);
  const r = await call(env, "id=222", await makeToken(env));
  assert.equal(r.body.card.name, "Dylan Sampson #308 [Refractor]");
  assert.equal(r.body.prices.raw, 15);
});

test("no SportsCardsPro token: eBay asks, and says so", async () => {
  const env = { ...baseEnv(), SPORTSCARDSPRO_TOKEN: "" }, calls = []; globalThis.fetch = fakeNet(calls);
  const r = await call(env, "q=" + encodeURIComponent("2025 Topps Chrome Dylan Sampson #308"), await makeToken(env));
  assert.equal(r.body.source, "ebay");
  assert.equal(r.body.prices.raw, 6);
  assert.equal(r.body.prices.psa10, 70);
  assert.match(r.body.note, /SportsCardsPro/);
  assert.ok(!calls.some((u) => u.includes("sportscardspro")));
});

test("a non-eBay link is turned away", async () => {
  const env = baseEnv(), calls = []; globalThis.fetch = fakeNet(calls);
  const r = await call(env, "q=" + encodeURIComponent("https://example.com/card"), await makeToken(env));
  assert.equal(r.status, 400);
});

// ---------- CompSniper ----------
function fakeCs(calls, { guide = true } = {}) {
  const base = fakeNet(calls);
  return async (url, opt = {}) => {
    url = String(url);
    if (!url.startsWith("https://api.compsniper.com/")) return base(url, opt);
    calls.push(url + " auth=" + opt.headers?.authorization);
    const ok = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
    const u = new URL(url);
    if (u.pathname === "/v1/items/details") return ok({ itemId: u.searchParams.get("itemId"), priceGuide: guide ? { source: "ebay_price_guide", psa: { specId: "5217539" }, card: { cardName: "Dylan Sampson" } } : null });
    if (u.pathname === "/v1/psa/search") return ok({ items: [
      { specId: "999", subject: "Dylan Sampson", cardNumber: "45", setName: "Topps Chrome", year: "2025" },
      { specId: "5217539", subject: "Dylan Sampson", cardNumber: "308", setName: "Topps Chrome", year: "2025" } ] });
    if (u.pathname === "/v1/psa/card") return ok({
      card: { specId: u.searchParams.get("specId"), subject: "Dylan Sampson", cardNumber: "308", setName: "Topps Chrome", year: "2025" },
      priceByGrade: [{ grade: "10", sales: 12, averagePrice: 58.5, latestPrice: 60 }, { grade: "9", sales: 7, averagePrice: 19 }, { grade: "8", sales: 0, averagePrice: null }],
      population: { total: 200, gemRate: 30.5, grades: [{ grade: "10", count: 61 }, { grade: "9", count: 90 }, { grade: "8", count: 49 }] } });
    if (u.pathname === "/v1/scrape") return ok({ summary: { count: 4, median: 20 }, items: [
      { title: "2025 Topps Chrome Dylan Sampson #308", soldPrice: 5 }, { title: "2025 Topps Chrome Dylan Sampson #308 RC", soldPrice: 7 },
      { title: "2025 Topps Chrome Dylan Sampson #308 PSA 10", soldPrice: 60 }, { title: "Dylan Sampson 308", soldPrice: 6 } ] });
    return ok({ error: "nope" }, 400);
  };
}
const csEnv = () => ({ ...baseEnv(), COMPSNIPER_API_KEY: "cs_live_secret" });

test("CompSniper: eBay link -> eBay's PSA spec -> prices by grade, pop odds, raw sold comps", async () => {
  const env = csEnv(), calls = []; globalThis.fetch = fakeCs(calls);
  const r = await call(env, "deep=1&q=" + encodeURIComponent("https://www.ebay.com/itm/123456789012"), await makeToken(env));
  assert.equal(r.status, 200);
  const b = r.body;
  assert.equal(b.source, "compsniper");
  assert.equal(b.card.id, "5217539");
  assert.equal(b.card.name, "Dylan Sampson #308");
  assert.deepEqual(b.prices, { raw: 6, psa10: 58.5, psa9: 19, psa8: null });   // the PSA 10 sale is kept out of raw
  assert.deepEqual(b.counts, { raw: 3, psa10: 12, psa9: 7, psa8: 0 });
  assert.deepEqual(b.pop, { total: 200, gemRate: 30.5, nineRate: 45 });
  assert.equal(b.listing.price, 4.5);
  const cs = calls.filter((u) => u.includes("compsniper"));
  assert.equal(cs.length, 3);                                                  // details, card, scrape
  for (const u of cs) assert.ok(u.endsWith("auth=Bearer cs_live_secret"));
  assert.ok(!calls.some((u) => !u.includes("compsniper") && u.includes("cs_live_secret")));
  assert.ok(!JSON.stringify(b).includes("cs_live_secret"));
});

test("CompSniper: typed card is matched through PSA search, right card number first", async () => {
  const env = csEnv(), calls = []; globalThis.fetch = fakeCs(calls);
  const r = await call(env, "deep=1&q=" + encodeURIComponent("2025 Topps Chrome Dylan Sampson #308"), await makeToken(env));
  assert.equal(r.body.card.id, "5217539");
  assert.deepEqual(r.body.alternatives.map((a) => a.id), ["999"]);
  assert.ok(!calls.some((u) => u.includes("sportscardspro")));                // CompSniper wins over SportsCardsPro
});

test("CompSniper: listing without eBay's card match falls back to PSA search", async () => {
  const env = csEnv(), calls = []; globalThis.fetch = fakeCs(calls, { guide: false });
  const r = await call(env, "deep=1&q=" + encodeURIComponent("https://www.ebay.com/itm/123456789012"), await makeToken(env));
  assert.equal(r.body.card.id, "5217539");
  assert.ok(calls.some((u) => u.includes("/v1/psa/search")));
});

test("CompSniper: raw price from the card's own ungraded sales; medians of recent sales; 2 requests", async () => {
  const env = csEnv(), calls = [];
  const sale = (gradingCompany, grade, salePrice, extra = {}) => ({ gradingCompany, grade, salePrice, ...extra });
  globalThis.fetch = async (url, opt) => {
    url = String(url);
    if (!url.includes("compsniper")) return fakeNet(calls)(url, opt);
    calls.push(url);
    const ok = (b) => new Response(JSON.stringify(b), { status: 200 });
    const u = new URL(url);
    if (u.pathname === "/v1/psa/search") return ok({ items: [
      { specId: "2946739", description: "2018 Topps Update Mini US1 Shohei Ohtani", subject: "Shohei Ohtani", cardNumber: "US1", setName: "Topps Update Mini", year: "2018" },
      { specId: "2652943", description: "2018 Topps Update US1 Shohei Ohtani", subject: "Shohei Ohtani", cardNumber: "US1", setName: "Topps Update", year: "2018" } ] });
    if (u.pathname === "/v1/psa/card") return ok({
      card: { specId: "2652943", subject: "SHOHEI OHTANI", cardNumber: "#US1", setName: "TOPPS UPDATE", year: "2018", populationUrl: "https://www.psacard.com/pop/baseball-cards/2018/topps-update/161401" },
      priceByGrade: [{ grade: "10", sales: 1554, averagePrice: 435.49, latestPrice: 399.95 }, { grade: "9", sales: 1150, averagePrice: 164.79, latestPrice: 137, outliersLikely: true },
        { grade: "8", sales: 257, averagePrice: 103.2 }],
      population: { total: 100, gemRate: 54.23, grades: [{ grade: "10", count: 54 }, { grade: "9", count: 34 }] },
      items: [sale("UNGRADED", null, 75), sale("UNGRADED", null, 91), sale("UNGRADED", null, 100), sale("UNGRADED", null, 5000, { possibleMismatch: true }),
        sale("PSA", "10", 340), sale("PSA", "10", 350), sale("PSA", "10", 360), sale("PSA", "9", 130), sale("PSA", "9", 137)] });
    return new Response("{}", { status: 400 });
  };
  const r = await call(env, "deep=1&q=" + encodeURIComponent("2018 Topps Update Shohei Ohtani US1"), await makeToken(env));
  const b = r.body;
  assert.equal(b.card.id, "2652943");                     // base card beats the Mini
  assert.equal(b.card.name, "Shohei Ohtani #US1");
  assert.equal(b.card.set, "2018 Topps Update");
  assert.equal(b.prices.raw, 91);                         // the flagged mismatch is left out
  assert.equal(b.prices.psa10, 350);                      // median of the recent PSA 10s
  assert.equal(b.prices.psa9, 137);                       // few recent 9s and outliers flagged: latest sale
  assert.equal(b.prices.psa8, 103.2);
  assert.equal(b.counts.raw, 3);
  assert.equal(calls.length, 2);                          // no extra raw search
});

test("CompSniper quick look: one sold search, grades from titles", async () => {
  const env = csEnv(), calls = []; globalThis.fetch = fakeCs(calls);
  const r = await call(env, "q=" + encodeURIComponent("2025 Topps Chrome Dylan Sampson #308"), await makeToken(env));
  assert.equal(r.body.quick, true);
  assert.equal(r.body.prices.raw, 6);
  assert.equal(r.body.prices.psa10, 60);
  assert.equal(calls.filter((u) => u.includes("compsniper")).length, 1);
});
