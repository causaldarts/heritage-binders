// node --test tests/*.test.js  (eBay and PSA are faked; no keys needed)
import test from "node:test";
import assert from "node:assert/strict";
import { onRequestGet } from "../functions/api/grade.js";
import { makeToken } from "../functions/_lib/auth.js";

// A tiny in-memory stand-in for the D1 "docs" table.
function fakeDb() {
  const docs = new Map();
  return {
    docs,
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

const T = "2025 Topps Chrome Dylan Sampson";
const summaries = [
  { itemId: "v1|1|0", title: T + " #308 RC", price: { value: "6.00" }, buyingOptions: ["FIXED_PRICE"] },
  { itemId: "v1|2|0", title: T + " #308 Rookie", price: { value: "8.00" }, buyingOptions: ["FIXED_PRICE"] },
  { itemId: "v1|3|0", title: T + " #308 PSA 10 GEM MINT", price: { value: "60.00" }, buyingOptions: ["FIXED_PRICE"] },
  { itemId: "v1|4|0", title: T + " #308 PSA 10", price: { value: "70.00" }, buyingOptions: ["FIXED_PRICE"] },
  { itemId: "v1|5|0", title: T + " #308 PSA 9 MINT", price: { value: "20.00" }, buyingOptions: ["FIXED_PRICE"] },
  { itemId: "v1|6|0", title: T + " #308 PSA 8", price: { value: "9.00" }, buyingOptions: ["FIXED_PRICE"] },
  { itemId: "v1|7|0", title: T + " #308 no bids yet", price: { value: "0.99" }, currentBidPrice: { value: "0.99" }, buyingOptions: ["AUCTION"], bidCount: 0 },
  { itemId: "v1|8|0", title: "2025 Topps Chrome Cam Ward #1", price: { value: "5.00" }, buyingOptions: ["FIXED_PRICE"] },
  { itemId: "v1|9|0", title: T + " lot of 5", price: { value: "20.00" }, buyingOptions: ["FIXED_PRICE"] },
];

function fakeNet(calls, { psaStatus = 200 } = {}) {
  return async (url, opt = {}) => {
    url = String(url); calls.push({ url, auth: opt.headers?.authorization });
    const ok = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
    if (url.includes("/identity/v1/oauth2/token")) return ok({ access_token: "ebay", expires_in: 7200 });
    if (url.includes("/item_summary/search")) return ok({ itemSummaries: summaries });
    if (url.includes("/buy/browse/v1/item/")) return ok({ localizedAspects: [{ name: "Certification Number", value: "123456789" }] });
    if (url.includes("api.psacard.com") && psaStatus !== 200) return ok({ Message: "Access to this API is limited to approved customers." }, psaStatus);
    if (url.includes("/cert/GetByCertNumber/123456789")) return ok({ PSACert: { CertNumber: "123456789", SpecID: 9876, CardGrade: "GEM MT 10", Year: "2025", Brand: "TOPPS CHROME", Subject: "DYLAN SAMPSON", CardNumber: "308" } });
    if (url.includes("/pop/GetPSASpecPopulation/9876")) return ok({ SpecID: 9876, Description: "2025 Topps Chrome Dylan Sampson", PSAPop: { Auth: 2, Grade1: 0, Grade8: 30, Grade9: 50, Grade10: 20, Total: 102 } });
    return ok({}, 404);
  };
}

async function call(env, q, token) {
  const request = new Request("https://gavelandglove.com/api/grade?q=" + encodeURIComponent(q), { headers: token ? { authorization: "Bearer " + token } : {} });
  const r = await onRequestGet({ request, env });
  return { status: r.status, body: await r.json() };
}
const baseEnv = () => ({ ADMIN_PASSWORD: "pw", EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "s", PSA_TOKEN: "psa-secret", DB: fakeDb() });

test("search needs a sign-in", async () => {
  const env = baseEnv(), calls = [];
  globalThis.fetch = fakeNet(calls);
  const r = await call(env, T, null);
  assert.equal(r.status, 401);
  assert.equal(calls.length, 0);
});

test("eBay prices, cert, PSA spec and pop", async () => {
  const env = baseEnv(), calls = [];
  globalThis.fetch = fakeNet(calls);
  const r = await call(env, T, await makeToken(env));
  assert.equal(r.status, 200);
  const b = r.body;
  assert.equal(b.found, 7);                              // the other player and the lot are left out
  assert.equal(b.prices.raw.median, 7);                  // 6 and 8; the no-bid auction is ignored
  assert.equal(b.prices.psa10.median, 65);
  assert.equal(b.prices.psa9.median, 20);
  assert.equal(b.prices.psa8.median, 9);
  assert.equal(b.cert.number, "123456789");
  assert.equal(b.psa.specId, 9876);
  assert.equal(b.psa.total, 100);                        // graded copies, without "Auth"
  assert.equal(b.psa.gemRate, 20);
  assert.equal(b.psa.nineRate, 50);
  // The PSA key goes only to PSA, as a bearer token, and never comes back in the reply.
  for (const c of calls.filter((c) => c.url.includes("psacard"))) assert.equal(c.auth, "bearer psa-secret");
  for (const c of calls.filter((c) => !c.url.includes("psacard"))) assert.ok(!String(c.auth || "").includes("psa-secret"));
  assert.ok(!JSON.stringify(b).includes("psa-secret"));

  // A repeat search is answered from storage: no new eBay or PSA calls.
  const n = calls.length;
  await call(env, T, await makeToken(env));
  assert.equal(calls.length, n);
});

test("PSA refusing still gives eBay prices and says why", async () => {
  const env = baseEnv(), calls = [];
  globalThis.fetch = fakeNet(calls, { psaStatus: 403 });
  const r = await call(env, T, await makeToken(env));
  assert.equal(r.status, 200);
  assert.equal(r.body.psa, null);
  assert.match(r.body.psaNote, /403.*approved customers/);
  assert.equal(r.body.prices.psa10.median, 65);
});

test("no PSA_TOKEN: says so", async () => {
  const env = { ...baseEnv(), PSA_TOKEN: "" }, calls = [];
  globalThis.fetch = fakeNet(calls);
  const r = await call(env, T, await makeToken(env));
  assert.match(r.body.psaNote, /PSA_TOKEN/);
  assert.ok(!calls.some((c) => c.url.includes("psacard")));
});
