// eBay Browse API helpers for the auctions page.
// Needs EBAY_CLIENT_ID and EBAY_CLIENT_SECRET (a free "Production" keyset from developer.ebay.com).
// The Browse API only shows live listings; sold prices come from links to eBay's own sold search.
export const SPORTS_CARD_SINGLES = "261328";   // eBay category: Sports Trading Card Singles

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

export async function ebayGet(env, path) {
  const r = await fetch("https://api.ebay.com" + path, {
    headers: { authorization: "Bearer " + (await appToken(env)), "X-EBAY-C-MARKETPLACE-ID": "EBAY_US" },
  });
  if (!r.ok) {
    let msg = ""; try { msg = (await r.json()).errors?.[0]?.message || ""; } catch {}
    throw new Error("eBay request failed (" + r.status + ")" + (msg ? ": " + msg : ""));
  }
  return r.json();
}

export async function browse(env, params) {
  const r = await fetch("https://api.ebay.com/buy/browse/v1/item_summary/search?" + new URLSearchParams(params), {
    headers: { authorization: "Bearer " + (await appToken(env)), "X-EBAY-C-MARKETPLACE-ID": "EBAY_US" },
  });
  if (!r.ok) {
    let msg = ""; try { msg = (await r.json()).errors?.[0]?.message || ""; } catch {}
    throw new Error("eBay search failed (" + r.status + ")" + (msg ? ": " + msg : ""));
  }
  return r.json();
}
const aspectFilter = (filters) => {
  const parts = Object.entries(filters || {}).map(([k, v]) => k + ":{" + v + "}");
  return parts.length ? "categoryId:" + SPORTS_CARD_SINGLES + "," + parts.join(",") : null;
};
export const bigImage = (u) => (u || "").replace(/\/s-l\d+\.(jpg|jpeg|png|webp)/i, "/s-l500.$1");

// One search result, cut down to what the pages show.
function summarize(it) {
  const auction = (it.buyingOptions || []).includes("AUCTION");
  const p = (auction ? it.currentBidPrice : null) || it.price || {};
  const ship = it.shippingOptions?.[0];
  return {
    id: it.itemId, title: it.title, url: it.itemWebUrl,
    image: bigImage(it.image?.imageUrl || it.thumbnailImages?.[0]?.imageUrl || it.additionalImages?.[0]?.imageUrl || ""),
    auction, buyNow: (it.buyingOptions || []).includes("FIXED_PRICE"), bestOffer: (it.buyingOptions || []).includes("BEST_OFFER"),
    bid: p.value != null ? +p.value : null, currency: p.currency || "USD",
    binPrice: auction && it.price && it.currentBidPrice && it.price.value !== it.currentBidPrice.value ? +it.price.value : null,
    bids: it.bidCount ?? 0,
    endsAt: it.itemEndDate || null, listedAt: it.itemCreationDate || null,
    shipping: ship?.shippingCost?.value != null ? +ship.shippingCost.value : null,
    shipType: ship?.shippingCostType || "",
    condition: it.condition || "",
    seller: it.seller?.username || "", feedback: it.seller?.feedbackScore ?? null, positive: it.seller?.feedbackPercentage || "",
    location: [it.itemLocation?.stateOrProvince, it.itemLocation?.country].filter(Boolean).join(", "),
    watchers: it.watchCount ?? null,
  };
}

// One search from the filter boxes on the page.
// f: { player, team, kw, exclude, graded, rookie, auto, type: auction|bin|all, sort, max, offset }
export async function searchBoxes(env, f) {
  const clean = (v) => String(v || "").replace(/[{}|,:]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  const yn = (v) => (v === "yes" ? "Yes" : v === "no" ? "No" : "");
  const filters = {};
  if (clean(f.team)) filters.Team = clean(f.team);
  if (yn(f.graded)) filters.Graded = yn(f.graded);
  if (yn(f.auto)) filters.Autographed = yn(f.auto);
  if (f.rookie === "yes") filters.Features = "Rookie";
  if (clean(f.sport)) filters.Sport = clean(f.sport);
  const q = [clean(f.player), clean(f.kw)].filter(Boolean).join(" ");
  const type = f.type === "bin" ? "FIXED_PRICE" : f.type === "all" ? "AUCTION|FIXED_PRICE" : "AUCTION";
  const filter = ["buyingOptions:{" + type + "}"];
  const max = f.max !== "" && f.max != null && isFinite(+f.max) ? Math.max(0, +f.max) : null;
  if (max != null) filter.push("price:[.." + max + "]", "priceCurrency:USD");
  const sorts = { ending: "endingSoonest", new: "newlyListed", low: "price", high: "-price" };
  const params = { category_ids: SPORTS_CARD_SINGLES, sort: sorts[f.sort] || "endingSoonest", limit: "50", offset: String(Math.max(0, +f.offset || 0)), filter: filter.join(",") };
  if (q) params.q = q;
  const af = aspectFilter(filters); if (af) params.aspect_filter = af;
  const j = await browse(env, params);
  const drop = String(f.exclude || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  const list = j.itemSummaries || [];
  await fillMissingImages(env, list);
  const items = list.map(summarize).filter((it) => !drop.some((w) => (it.title || "").toLowerCase().includes(w)));
  return { items, total: j.total ?? items.length, next: j.next ? (+params.offset + 50) : null, query: { q, filters, type } };
}

// Search results sometimes leave the photo out; the full listing (getItems, 20 at a time) has it.
async function fillMissingImages(env, list) {
  const missing = list.filter((it) => !(it.image?.imageUrl || it.thumbnailImages?.[0]?.imageUrl || it.additionalImages?.[0]?.imageUrl));
  for (let i = 0; i < missing.length; i += 20) {
    const batch = missing.slice(i, i + 20);
    try {
      const r = await fetch("https://api.ebay.com/buy/browse/v1/item/?item_ids=" + encodeURIComponent(batch.map((b) => b.itemId).join(",")), {
        headers: { authorization: "Bearer " + (await appToken(env)), "X-EBAY-C-MARKETPLACE-ID": "EBAY_US" },
      });
      if (!r.ok) continue;
      const byId = Object.fromEntries(((await r.json()).items || []).map((x) => [x.itemId, x]));
      for (const b of batch) {
        const full = byId[b.itemId];
        const url = full?.image?.imageUrl || full?.additionalImages?.[0]?.imageUrl;
        if (url) b.image = { imageUrl: url };
      }
    } catch {}
  }
}

// eBay's item specifics (filters) and their most common values, for the search editor.
export async function getAspects(env, q, filters) {
  const params = { category_ids: SPORTS_CARD_SINGLES, limit: "1", fieldgroups: "ASPECT_REFINEMENTS", filter: "buyingOptions:{AUCTION}" };
  if (q) params.q = q;
  const af = aspectFilter(filters); if (af) params.aspect_filter = af;
  const j = await browse(env, params);
  return (j.refinement?.aspectDistributions || []).map((a) => ({
    name: a.localizedAspectName,
    values: (a.aspectValueDistributions || []).map((v) => ({ v: v.localizedAspectValue, n: v.matchCount || 0 })),
  })).filter((a) => a.values.length);
}

// Everything one seller has live in Sports Mem, Cards & Fan Shop (category 64482), for the public For sale page.
// Browse API: up to 200 a page; stops at 1,000 listings.
export const SPORTS_MEM = "64482";
export async function sellerListings(env, seller) {
  const out = [];
  let total = 0;
  for (let offset = 0; offset < 1000; offset += 200) {
    const j = await browse(env, { category_ids: SPORTS_MEM, filter: "sellers:{" + seller + "}", sort: "newlyListed", limit: "200", offset: String(offset) });
    const list = j.itemSummaries || [];
    total = j.total ?? out.length + list.length;
    await fillMissingImages(env, list);
    out.push(...list.map(summarize));
    if (!j.next || !list.length) break;
  }
  return { items: out, total };
}

// ---------- sport of each listing, for the For Sale filter ----------
// eBay's own "Sport" item specific is the best answer; the title is the fallback for listings eBay's
// search hasn't indexed yet or that sit outside Sports Trading Card Singles.
export const SHOP_SPORTS = [
  { key: "baseball", aspect: /baseball/i, title: /\b(baseball|mlb|bowman|heritage|allen ?& ?ginter|stadium club baseball|topps (chrome|update|series)|milb)\b/i },
  { key: "basketball", aspect: /basketball/i, title: /\b(basketball|nba|wnba|hoops|ncaa ?b)\b/i },
  { key: "football", aspect: /^(american )?football$/i, title: /\b(football|nfl|ncaa ?f)\b/i },
  { key: "hockey", aspect: /hockey/i, title: /\b(hockey|nhl|upper deck young guns)\b/i },
  { key: "soccer", aspect: /soccer|^football \(soccer\)$/i, title: /\b(soccer|premier league|mls|uefa|fifa|bundesliga|la liga)\b/i },
  { key: "racing", aspect: /racing|nascar|motor|formula/i, title: /\b(nascar|racing|daytona|formula 1|f1)\b/i },
];
export const sportFromTitle = (t) => (SHOP_SPORTS.find((s) => s.title.test(t || "")) || {}).key || "";

// { legacyItemId: sportKey } for one seller's live card singles, from eBay's Sport refinement.
export async function sellerSports(env, seller) {
  const out = {};
  const base = { category_ids: SPORTS_CARD_SINGLES, filter: "sellers:{" + seller + "}" };
  const ref = await browse(env, { ...base, limit: "1", fieldgroups: "ASPECT_REFINEMENTS" });
  const aspect = (ref.refinement?.aspectDistributions || []).find((a) => a.localizedAspectName === "Sport");
  for (const v of aspect?.aspectValueDistributions || []) {
    const key = (SHOP_SPORTS.find((s) => s.aspect.test(v.localizedAspectValue)) || {}).key || "other";
    for (let offset = 0; offset < 1000; offset += 200) {
      const j = await browse(env, { ...base, limit: "200", offset: String(offset),
        aspect_filter: "categoryId:" + SPORTS_CARD_SINGLES + ",Sport:{" + v.localizedAspectValue + "}" });
      for (const it of j.itemSummaries || []) out[it.legacyItemId || String(it.itemId).split("|")[1]] = key;
      if (!j.next) break;
    }
  }
  return out;
}
