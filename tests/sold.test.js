// node --test tests/*.test.js  (CompSniper and eBay are faked)
import test from "node:test";
import assert from "node:assert/strict";
import { soldFor } from "../functions/_lib/sold.js";

function fakeDb() {
  const docs = new Map();
  return { prepare(sql) { let a = []; const st = { bind: (...x) => { a = x; return st; },
    run: async () => { if (/^INSERT INTO docs/.test(sql)) docs.set(a[0], a[1]); return {}; },
    first: async () => (/FROM docs/.test(sql) && docs.has(a[0]) ? { v: docs.get(a[0]) } : null), all: async () => ({ results: [] }) }; return st; } };
}
const ok = (b) => new Response(JSON.stringify(b), { status: 200 });
function net(calls, { guide }) {
  return async (url) => {
    url = String(url); calls.push(url); const u = new URL(url);
    if (url.includes("oauth2/token")) return ok({ access_token: "t", expires_in: 7200 });
    if (u.hostname === "api.ebay.com") return ok({ title: "2024 Bowman Chrome Prospects Gold Refractor Jane Doe #BCP-1 /50 Auto",
      localizedAspects: [{ name: "Season", value: "2024" }, { name: "Set", value: "Bowman Chrome Prospects" }, { name: "Player/Athlete", value: "Jane Doe" },
        { name: "Card Number", value: "BCP-1" }, { name: "Parallel/Variety", value: "Gold Refractor" }, { name: "Autographed", value: "Yes" }] });
    if (u.pathname === "/v1/items/details") return ok({ title: "x", priceGuide: guide ? { psa: { specId: "77" }, card: {} } : null });
    if (u.pathname === "/v1/psa/card") return ok({ timeRangeMonths: 12, card: { subject: "JANE DOE", cardNumber: "#BCP-1", setName: "BOWMAN CHROME PROSPECTS", year: "2024" },
      priceByGrade: [{ grade: "9", sales: 4, averagePrice: 100, minPrice: 80, maxPrice: 120, latestPrice: 90 }, { grade: "10", sales: 6, averagePrice: 300, minPrice: 250, maxPrice: 400, latestPrice: 310 }],
      population: { total: 40, gemRate: 25 },
      items: [{ gradingCompany: "UNGRADED", salePrice: 40, saleDate: "2026-12-01" }, { gradingCompany: "UNGRADED", salePrice: 50 }, { gradingCompany: "PSA", grade: "10", salePrice: 280 },
        { gradingCompany: "PSA", grade: "10", salePrice: 300 }, { gradingCompany: "PSA", grade: "10", salePrice: 320, url: "https://www.ebay.com/itm/5" }] });
    if (u.pathname === "/v1/scrape") return ok({ matchQuality: "exact", items: [
      { title: "Jane Doe Gold Refractor auto /50", soldPrice: 60 }, { title: "Jane Doe Gold Refractor auto /50", soldPrice: 80 },
      { title: "Jane Doe Gold auto /50 PSA 10", soldPrice: 300 }, { title: "Jane Doe Gold auto BGS 9.5", soldPrice: 200 }] });
    return new Response("{}", { status: 404 });
  };
}
const env = () => ({ DB: fakeDb(), COMPSNIPER_API_KEY: "k", EBAY_CLIENT_ID: "i", EBAY_CLIENT_SECRET: "s" });

test("sold, deep: eBay's card match -> PSA sales by grade, raw from ungraded sales, kept a day", async () => {
  const e = env(), calls = []; globalThis.fetch = net(calls, { guide: true });
  const s = await soldFor(e, "v1|123456789012|0", { role: "owner" }, { deep: true });
  assert.equal(s.source, "psa");
  assert.deepEqual(s.rows.map((r) => r.grade), ["Raw", "PSA 10", "PSA 9"]);
  assert.equal(s.rows[0].median, 45);
  assert.equal(s.rows[1].median, 300);      // 3 recent PSA 10s
  assert.equal(s.rows[2].median, null);     // too few recent 9s: the page shows the average
  assert.equal(s.rows[2].average, 100);
  assert.equal(s.card.name, "Jane Doe #BCP-1");
  assert.deepEqual(s.pop, { total: 40, gemRate: 25 });
  assert.ok(calls.some((u) => u.includes("itemId=123456789012")));
  const n = calls.length; await soldFor(e, "v1|123456789012|0", { role: "owner" }, { deep: true }); assert.equal(calls.length, n);
});

test("sold, quick: sold eBay listings for the card's words, grouped by grade, 1 request", async () => {
  const e = env(), calls = []; globalThis.fetch = net(calls, { guide: true });
  const s = await soldFor(e, "v1|123456789012|0");
  assert.equal(calls.filter((u) => u.includes("compsniper")).length, 1);
  assert.equal(s.source, "ebay");
  assert.equal(s.keyword, "2024 Bowman Chrome Prospects Jane Doe #BCP-1 Gold Refractor auto");
  assert.deepEqual(s.rows.map((r) => [r.grade, r.n, r.median]), [["Raw", 2, 70], ["PSA 10", 1, 300], ["BGS 9.5", 1, 200]]);
});

test("sold: not a listing number", async () => {
  await assert.rejects(() => soldFor(env(), "abc"), /eBay listing/);
});

test("sold, deep with no eBay card match says so", async () => {
  const e = env(), calls = []; globalThis.fetch = net(calls, { guide: false });
  const s = await soldFor(e, "v1|123456789012|0", { role: "owner" }, { deep: true });
  assert.equal(s.source, "none");
  assert.match(s.note, /no exact card match/);
});

test("daily limit: lookups per person, owner unlimited, saved answers free", async () => {
  const e = { ...env(), COMPSNIPER_DAILY_LIMIT: "2" }, calls = []; globalThis.fetch = net(calls, { guide: true });
  const nick = { role: "friend", id: "nick1", name: "Nick" };
  const a = await soldFor(e, "v1|123456789012|0", nick);                       // quick: 1 lookup
  assert.deepEqual(a.usage, { used: 1, limit: 2, left: 1 });
  const again = await soldFor(e, "v1|123456789012|0", nick);                   // saved: free
  assert.equal(again.saved, true);
  assert.equal(again.usage.used, 1);
  const d = await soldFor(e, "v1|123456789012|0", nick, { deep: true });       // deep: 2 requests, still 1 lookup
  assert.deepEqual(d.usage, { used: 2, limit: 2, left: 0 });
  await assert.rejects(() => soldFor(e, "v1|223456789012|0", nick), (err) => err.status === 429 && /used today's 2/.test(err.message));
  const ryan = await soldFor(e, "v1|223456789012|0", { role: "guest", id: "ryan1" });   // someone else's day is separate
  assert.equal(ryan.usage.used, 1);
  const owner = await soldFor(e, "v1|323456789012|0", { role: "owner" });
  assert.equal(owner.usage.limit, null);
});

test("daily limit defaults to 20", async () => {
  const e = env(), calls = []; globalThis.fetch = net(calls, { guide: true });
  const a = await soldFor(e, "v1|123456789012|0", { role: "friend", id: "x" });
  assert.equal(a.usage.limit, 20);
});
