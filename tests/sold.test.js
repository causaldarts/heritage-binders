// node --test tests/*.test.js  (CompSniper and eBay are faked)
import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { soldFor } from "../functions/_lib/sold.js";

const ok = (b) => new Response(JSON.stringify(b), { status: 200 });
function net(calls, { guide, graded = false }) {
  return async (url) => {
    url = String(url); calls.push(url); const u = new URL(url);
    if (url.includes("oauth2/token")) return ok({ access_token: "t", expires_in: 7200 });
    if (u.hostname === "api.ebay.com") return ok({ title: "2024 Bowman Chrome Prospects Gold Refractor Jane Doe #BCP-1 /50 Auto",
      localizedAspects: [{ name: "Season", value: "2024" }, { name: "Set", value: "Bowman Chrome Prospects" }, { name: "Player/Athlete", value: "Jane Doe" },
        { name: "Card Number", value: /%7C[2-9]23456789012/.test(url) ? "BCP-" + u.pathname.match(/%7C(\d)/)[1] : "BCP-1" }, { name: "Parallel/Variety", value: "Gold Refractor" }, { name: "Autographed", value: "Yes" },
        ...(graded ? [{ name: "Professional Grader", value: "Professional Sports Authenticator (PSA)" }, { name: "Grade", value: "10" }] : [])] });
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
const env = () => ({ DB: d1(), COMPSNIPER_API_KEY: "k", EBAY_CLIENT_ID: "i", EBAY_CLIENT_SECRET: "s" });

test("sold, deep: eBay's card match -> PSA sales by grade, raw from ungraded sales, kept a day", async () => {
  const e = env(), calls = []; globalThis.fetch = net(calls, { guide: true });
  const s = await soldFor(e, "v1|123456789012|0", { role: "owner" }, { deep: true });
  assert.equal(s.source, "psa");
  assert.equal(s.grade, "Raw");
  assert.deepEqual(s.rows.map((r) => r.grade), ["Raw"]);   // a raw listing only sees raw sales
  assert.equal(s.rows[0].median, 45);
  assert.ok(s.sales.every((x) => x.grade === "Raw"));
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
  assert.deepEqual(s.rows.map((r) => [r.grade, r.n, r.median]), [["Raw", 2, 70]]);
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
  const e = { ...env(), COMPSNIPER_FRIEND_DAILY: "2" }, calls = []; globalThis.fetch = net(calls, { guide: true });
  const nick = { role: "friend", id: "nick1", name: "Nick" };
  const a = await soldFor(e, "v1|123456789012|0", nick);                       // quick: 1 lookup
  assert.deepEqual(a.usage, { used: 1, limit: 2, left: 1 });
  const again = await soldFor(e, "v1|123456789012|0", nick);                   // saved: free
  assert.equal(again.saved, true);
  assert.equal(again.usage.used, 1);
  const d = await soldFor(e, "v1|123456789012|0", nick, { deep: true });       // deep: 2 requests, still 1 lookup
  assert.deepEqual(d.usage, { used: 2, limit: 2, left: 0 });
  await assert.rejects(() => soldFor(e, "v1|223456789012|0", nick), (err) => err.status === 429 && /used today's 2/.test(err.message));
  const same = await soldFor(e, "v1|123456789099|0", nick);                    // another listing of the same card: free too
  assert.equal(same.saved, true);
  const ryan = await soldFor(e, "v1|223456789012|0", { role: "guest", id: "ryan1" });   // someone else's day is separate
  assert.equal(ryan.usage.used, 1);
  const owner = await soldFor(e, "v1|323456789012|0", { role: "owner" });
  assert.equal(owner.usage.limit, null);
});

test("daily limits default to 50 a friend, 100 for all guests", async () => {
  const e = env(), calls = []; globalThis.fetch = net(calls, { guide: true });
  const a = await soldFor(e, "v1|123456789012|0", { role: "friend", id: "x" });
  assert.equal(a.usage.limit, 50);
  const g = await soldFor(e, "v1|223456789012|0", { role: "guest", id: "y" });
  assert.equal(g.usage.limit, 100);
});

test("sold: a PSA 10 listing sees only PSA 10 sales, quick and deep", async () => {
  const e = env(), calls = []; globalThis.fetch = net(calls, { guide: true, graded: true });
  const q = await soldFor(e, "v1|123456789012|0");
  assert.equal(q.grade, "PSA 10");
  assert.ok(calls.some((u) => u.includes("/v1/scrape") && (new URL(u).searchParams.get("keyword") || "").endsWith("PSA 10")));
  assert.deepEqual(q.rows.map((r) => [r.grade, r.median]), [["PSA 10", 300]]);
  const d = await soldFor(e, "v1|123456789012|0", { role: "owner" }, { deep: true });
  assert.deepEqual(d.rows.map((r) => [r.grade, r.median]), [["PSA 10", 300]]);
  assert.ok(d.sales.length && d.sales.every((x) => x.grade === "PSA 10"));
});
