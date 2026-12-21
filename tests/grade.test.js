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
