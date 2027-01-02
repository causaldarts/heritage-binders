// node --test tests/*.test.js  (eBay is faked)
import test from "node:test";
import assert from "node:assert/strict";
import { sellerListings, sportFromTitle } from "../functions/_lib/ebay.js";

const env = { EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "secret" };
const ok = (b) => new Response(JSON.stringify(b), { status: 200 });
const item = (n, seller) => ({ itemId: "v1|" + n + "|0", title: "Card " + n, itemWebUrl: "https://www.ebay.com/itm/" + n,
  image: { imageUrl: "https://i.ebayimg.com/x/s-l225.jpg" }, price: { value: "5.00", currency: "USD" }, buyingOptions: ["FIXED_PRICE"],
  seller: { username: seller } });
function fakeEbay(pages) {
  let i = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/oauth2/token")) return ok({ access_token: "t", expires_in: 7200 });
    return ok(pages[i++] || { itemSummaries: [] });
  };
}

test("keeps only the seller's own listings when eBay honours the filter", async () => {
  fakeEbay([{ total: 2, itemSummaries: [item(1, "mythic_dugout"), item(2, "Mythic_Dugout")] }]);
  const r = await sellerListings(env, "mythic_dugout");
  assert.equal(r.ignored, false);
  assert.deepEqual(r.items.map((x) => x.title), ["Card 1", "Card 2"]);
  assert.equal(r.total, 2);
});

test("drops other sellers and reports it when eBay ignores the seller filter", async () => {
  fakeEbay([{ total: 140964311, next: "more", itemSummaries: [item(1, "someone_else"), item(2, "mythic_dugout"), item(3, "shirts4u")] },
    { itemSummaries: [item(4, "mythic_dugout")] }]);
  const r = await sellerListings(env, "mythic_dugout");
  assert.equal(r.ignored, true);
  assert.deepEqual(r.items.map((x) => x.title), ["Card 2"]);
  assert.equal(r.total, 1);
});

test("sport from a title: a named sport beats a brand that is mostly baseball", () => {
  assert.equal(sportFromTitle("2024 Topps Heritage Football Jared Goff"), "football");
  assert.equal(sportFromTitle("2024 Topps Heritage Paul Skenes"), "baseball");
  assert.equal(sportFromTitle("2024 Bowman Chrome Baseball"), "baseball");
  assert.equal(sportFromTitle("Saquon Barkley base"), "");
});
