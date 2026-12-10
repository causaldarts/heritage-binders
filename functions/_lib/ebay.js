// eBay Browse API helpers for the auctions page.
// Needs EBAY_CLIENT_ID and EBAY_CLIENT_SECRET (a free "Production" keyset from developer.ebay.com).
// The Browse API only shows live listings; sold prices come from links to eBay's own sold search.
import { getDoc, putDoc } from "./auth.js";

export const SPORTS_CARD_SINGLES = "261328";   // eBay category: Sports Trading Card Singles
const CONFIG_KEY = "auctions/config";

let cached = null;                              // { token, exp } kept while the function instance lives
async function appToken(env) {
  if (cached && cached.exp > Date.now() + 60e3) return cached.token;
  const r = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: "Basic " + btoa(env.EBAY_CLIENT_ID + ":" + env.EBAY_CLIENT_SECRET),
    },
    body: "grant_type=client_credentials&scope=" + encodeURIComponent("https://api.ebay.com/oauth/api_scope"),
  });
  if (!r.ok) throw new Error("eBay sign-in failed (" + r.status + "): check EBAY_CLIENT_ID and EBAY_CLIENT_SECRET");
  const j = await r.json();
  cached = { token: j.access_token, exp: Date.now() + (j.expires_in || 7200) * 1000 };
  return cached.token;
}

export function ebayProblem(env) {
  const missing = [];
  if (!env.EBAY_CLIENT_ID) missing.push("EBAY_CLIENT_ID");
  if (!env.EBAY_CLIENT_SECRET) missing.push("EBAY_CLIENT_SECRET");
  if (!env.DB) missing.push("DB (D1 database binding)");
  return missing.length ? "Auctions setup is missing: " + missing.join(", ") : "";
}

// One saved search: { id, name, q, maxBid, minBids }
export function cleanSearch(s, i) {
  const num = (v) => (v === "" || v == null || !isFinite(+v) ? null : Math.max(0, +v));
  return {
    id: String(s.id || "s" + Date.now().toString(36) + i).slice(0, 40),
    name: String(s.name || s.q || "Search").slice(0, 80),
    q: String(s.q || "").slice(0, 200),
    maxBid: num(s.maxBid),
    minBids: num(s.minBids) ?? 0,
  };
}

const STARTER = [
  { id: "bowman1st", name: "Bowman Chrome 1st autos", q: "bowman chrome 1st auto", maxBid: null, minBids: 0 },
  { id: "psa10rc", name: "PSA 10 rookies", q: "psa 10 rookie rc", maxBid: null, minBids: 0 },
];

export async function getConfig(env) {
  const c = (await getDoc(env, CONFIG_KEY)) || {};
  return { searches: Array.isArray(c.searches) ? c.searches : STARTER };
}
export async function saveConfig(env, body) {
  const searches = (Array.isArray(body.searches) ? body.searches : []).slice(0, 25).map(cleanSearch).filter((s) => s.q);
  const cfg = { searches };
  await putDoc(env, CONFIG_KEY, cfg);
  return cfg;
}

// Live auctions for one saved search, soonest ending first.
export async function searchAuctions(env, s, limit = 50) {
  const filter = ["buyingOptions:{AUCTION}"];
  if (s.maxBid != null) filter.push("price:[..%MAX%]", "priceCurrency:USD");
  const p = new URLSearchParams({
    q: s.q,
    category_ids: SPORTS_CARD_SINGLES,
    sort: "endingSoonest",
    limit: String(limit),
    filter: filter.join(",").replace("%MAX%", String(s.maxBid)),
  });
  const r = await fetch("https://api.ebay.com/buy/browse/v1/item_summary/search?" + p, {
    headers: { authorization: "Bearer " + (await appToken(env)), "X-EBAY-C-MARKETPLACE-ID": "EBAY_US" },
  });
  if (!r.ok) throw new Error("eBay search failed (" + r.status + ") for \"" + s.q + "\"");
  const j = await r.json();
  return (j.itemSummaries || []).map((it) => {
    const bid = it.currentBidPrice || it.price || {};
    return {
      id: it.itemId,
      title: it.title,
      image: it.image?.imageUrl || it.thumbnailImages?.[0]?.imageUrl || "",
      url: it.itemWebUrl,
      bid: bid.value != null ? +bid.value : null,
      currency: bid.currency || "USD",
      bids: it.bidCount ?? 0,
      endsAt: it.itemEndDate || null,
      shipping: it.shippingOptions?.[0]?.shippingCost?.value != null ? +it.shippingOptions[0].shippingCost.value : null,
      seller: it.seller?.username || "",
    };
  }).filter((it) => it.bids >= (s.minBids || 0) && (s.maxBid == null || it.bid == null || it.bid <= s.maxBid));
}

export const soldUrl = (q) =>
  "https://www.ebay.com/sch/i.html?_nkw=" + encodeURIComponent(q) + "&_sacat=" + SPORTS_CARD_SINGLES + "&LH_Sold=1&LH_Complete=1";
