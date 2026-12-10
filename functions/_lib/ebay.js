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

// One saved search:
// { id, name, q (title words, optional), exclude (words to drop), filters: { "<eBay item specific>": "<value>" },
//   maxBid, minBids, sort }
// filters use eBay's own item specifics for Sports Trading Card Singles, e.g. { Sport: "Baseball", Autographed: "Yes" }.
const SORTS = ["endingSoonest", "newlyListed", "price", "-price"];
export function cleanSearch(s, i) {
  const num = (v) => (v === "" || v == null || !isFinite(+v) ? null : Math.max(0, +v));
  const str = (v, n) => String(v ?? "").replace(/[{}|]/g, " ").trim().slice(0, n);
  const filters = {};
  for (const [k, v] of Object.entries(s.filters && typeof s.filters === "object" ? s.filters : {}).slice(0, 10)) {
    const name = str(k, 60).replace(/[:,]/g, " ").trim(), val = str(v, 80).replace(/,/g, " ").trim();
    if (name && val) filters[name] = val;
  }
  return {
    id: String(s.id || "s" + Date.now().toString(36) + i).slice(0, 40),
    name: String(s.name || s.q || Object.values(filters).join(" ") || "Search").slice(0, 80),
    q: String(s.q || "").slice(0, 200).trim(),
    exclude: String(s.exclude || "").slice(0, 200).trim(),
    filters,
    maxBid: num(s.maxBid),
    minBids: num(s.minBids) ?? 0,
    sort: SORTS.includes(s.sort) ? s.sort : "endingSoonest",
    kind: s.kind === "player" ? "player" : "search",
    autos: !!s.autos,
  };
}

const STARTER = [
  { id: "bowman1st", name: "Bowman Chrome 1st autos", q: "bowman chrome 1st", exclude: "lot", filters: { Sport: "Baseball", Autographed: "Yes" }, maxBid: null, minBids: 0, sort: "endingSoonest" },
  { id: "psa10rc", name: "PSA 10 baseball rookies", q: "", exclude: "", filters: { Sport: "Baseball", Graded: "Yes", Grade: "10", Features: "Rookie" }, maxBid: null, minBids: 0, sort: "endingSoonest" },
];

export async function getConfig(env) {
  const c = (await getDoc(env, CONFIG_KEY)) || {};
  return { searches: (Array.isArray(c.searches) ? c.searches : STARTER).map(cleanSearch) };
}
export async function saveConfig(env, body) {
  const searches = (Array.isArray(body.searches) ? body.searches : []).slice(0, 25).map(cleanSearch)
    .filter((s) => s.q || Object.keys(s.filters).length);
  const cfg = { searches };
  await putDoc(env, CONFIG_KEY, cfg);
  return cfg;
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

async function browse(env, params) {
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

// Listings for one saved search.
// mode "ending": live auctions, soonest ending first.  mode "new": auctions and Buy It Now, newest first.
export async function searchListings(env, s, mode = "ending", limit = 50) {
  const filter = [mode === "new" ? "buyingOptions:{AUCTION|FIXED_PRICE}" : "buyingOptions:{AUCTION}"];
  if (s.maxBid != null) filter.push("price:[.." + s.maxBid + "]", "priceCurrency:USD");
  const params = { category_ids: SPORTS_CARD_SINGLES, sort: mode === "new" ? "newlyListed" : "endingSoonest", limit: String(limit), filter: filter.join(",") };
  if (s.q) params.q = s.q;
  const af = aspectFilter(s.filters); if (af) params.aspect_filter = af;
  const j = await browse(env, params);
  const drop = (s.exclude || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  const list = j.itemSummaries || [];
  await fillMissingImages(env, list);
  return list.map((it) => {
    const auction = (it.buyingOptions || []).includes("AUCTION");
    const p = (auction ? it.currentBidPrice : null) || it.price || {};
    return {
      id: it.itemId,
      title: it.title,
      image: bigImage(it.image?.imageUrl || it.thumbnailImages?.[0]?.imageUrl || it.additionalImages?.[0]?.imageUrl || ""),
      url: it.itemWebUrl,
      auction,
      bestOffer: (it.buyingOptions || []).includes("BEST_OFFER"),
      bid: p.value != null ? +p.value : null,
      currency: p.currency || "USD",
      bids: it.bidCount ?? 0,
      endsAt: it.itemEndDate || null,
      listedAt: it.itemCreationDate || null,
      shipping: it.shippingOptions?.[0]?.shippingCost?.value != null ? +it.shippingOptions[0].shippingCost.value : null,
      seller: it.seller?.username || "",
    };
  }).filter((it) => (!it.auction || it.bids >= (s.minBids || 0)) && (s.maxBid == null || it.bid == null || it.bid <= s.maxBid)
    && !drop.some((w) => (it.title || "").toLowerCase().includes(w)));
}
export const searchAuctions = (env, s, limit) => searchListings(env, s, "ending", limit);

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
  const items = list.map((it) => {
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
  }).filter((it) => !drop.some((w) => (it.title || "").toLowerCase().includes(w)));
  return { items, total: j.total ?? items.length, next: j.next ? (+params.offset + 50) : null, query: { q, filters, type } };
}

// The feed: every saved search merged. Each search's eBay answer is kept 3 minutes so a page
// left open doesn't use up eBay's daily call allowance.
export async function feed(env, searches, mode) {
  const out = new Map(), errors = [];
  await Promise.all(searches.map(async (s) => {
    const key = "feedcache/" + mode + "/" + JSON.stringify([s.q, s.filters, s.exclude, s.maxBid, s.minBids]);
    let items;
    const hit = await getDoc(env, key);
    if (hit && hit.at > Date.now() - 180e3) items = hit.items;
    else {
      try { items = await searchListings(env, s, mode, 50); await putDoc(env, key, { at: Date.now(), items }); }
      catch (e) { errors.push(s.name + ": " + e.message); items = hit?.items || []; }
    }
    for (const it of items) {
      const prev = out.get(it.id);
      if (prev) { if (!prev.watch.includes(s.name)) prev.watch.push(s.name); }
      else out.set(it.id, { ...it, watch: [s.name] });
    }
  }));
  const now = Date.now();
  let items = [...out.values()];
  if (mode === "new") items = items.filter((x) => !x.listedAt || now - new Date(x.listedAt) < 36 * 3600e3)
    .sort((a, b) => String(b.listedAt).localeCompare(String(a.listedAt)));
  else items = items.filter((x) => x.endsAt && new Date(x.endsAt) > now).sort((a, b) => new Date(a.endsAt) - new Date(b.endsAt));
  return { items, errors };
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

// eBay's own sold-listings page for the same search, with the item specifics as eBay's URL filters.
export const soldUrl = (s) => {
  const p = new URLSearchParams({ _nkw: s.q || "", _sacat: SPORTS_CARD_SINGLES, LH_Sold: "1", LH_Complete: "1" });
  for (const [k, v] of Object.entries(s.filters || {})) p.set(k, v);
  return "https://www.ebay.com/sch/i.html?" + p;
};
