// eBay Browse API helpers for the auctions page.
// Needs EBAY_CLIENT_ID and EBAY_CLIENT_SECRET (a free "Production" keyset from developer.ebay.com).
// The Browse API only shows live listings; sold prices come from links to eBay's own sold search.
import { hobbyTypos, nameJoined, nameParts, nameTypos } from "./typos.js";
import { broadQuery, fitScore, gloveScore, narrowKeep } from "./fit.js";
import { nearNames, realPlayers, swapped } from "./players.js";
export const SPORTS_CARD_SINGLES = "261328";   // eBay category: Sports Trading Card Singles

let cached = null;                              // { token, exp } kept while the function instance lives
export async function appToken(env) {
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
  return missing.length ? "eBay setup is missing: " + missing.join(", ") : "";
}
// What friends and guests see instead of setting names when eBay isn't set up (the owner sees ebayProblem).
export const EBAY_DOWN = "eBay look-ups aren't working on the site right now. We'll get it going again soon.";
export function ebayProblemFor(env, who) {
  const p = ebayProblem(env);
  return p && who?.role !== "owner" ? EBAY_DOWN : p;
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

// eBay leaves out shipping that depends on where the buyer is unless it's told a place. This asks as a buyer in the middle of
// the country, so a CALCULATED cost is close, not exact. For Auction Watch's searches; the public For Sale page doesn't show those.
const MIDDLE = { "X-EBAY-C-ENDUSERCTX": "contextualLocation=" + encodeURIComponent("country=US,zip=66101") };
export async function browse(env, params, { shipping = false } = {}) {
  const r = await fetch("https://api.ebay.com/buy/browse/v1/item_summary/search?" + new URLSearchParams(params), {
    headers: { authorization: "Bearer " + (await appToken(env)), "X-EBAY-C-MARKETPLACE-ID": "EBAY_US", ...(shipping ? MIDDLE : {}) },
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
export function summarize(it) {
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
    autoFormat: it.autoFormat || "",
  };
}

// The filter boxes, turned into eBay search pieces (shared by the plain search and Sleepers).
// f: { player, team, sport, kw, set, year, parallel, first, grader, exclude, graded, rookie, auto, type, sort, max, offset,
//      net: "broad" (catch misspellings too) | "narrow" (title must hold every word, spelled right) }
export const cleanBox = (v) => String(v || "").replace(/[{}|,:()]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
export const PARALLELS = { refractor: "refractor", gold: "gold", orange: "orange", red: "red", blue: "blue", green: "green", purple: "purple",
  black: "black", sapphire: "sapphire", atomic: "atomic", shimmer: "shimmer", superfractor: "superfractor", printing: "printing plate" };
export function searchPieces(f) {
  const yn = (v) => (v === "yes" ? "Yes" : v === "no" ? "No" : "");
  const filters = {};
  if (cleanBox(f.team)) filters.Team = cleanBox(f.team);
  if (yn(f.graded)) filters.Graded = yn(f.graded);
  if (yn(f.auto)) filters.Autographed = yn(f.auto);
  if (f.rookie === "yes") filters.Features = "Rookie";
  if (cleanBox(f.sport)) filters.Sport = cleanBox(f.sport);
  if (f.grader) filters.Graded = "Yes";
  // Card words that go in the search itself: year, set, 1st Bowman, parallel, grader, other words.
  const want = [cleanBox(f.year), cleanBox(f.set), f.first === "yes" ? "1st" : "", PARALLELS[f.parallel] || "",
    /^(psa|bgs|sgc|cgc)$/i.test(f.grader || "") ? f.grader.toUpperCase() : "", cleanBox(f.kw)].filter(Boolean);
  const extra = want.join(" ");
  const type = f.type === "bin" ? "FIXED_PRICE" : f.type === "all" ? "AUCTION|FIXED_PRICE" : "AUCTION";
  const filter = ["buyingOptions:{" + type + "}"];
  const max = f.max !== "" && f.max != null && +f.max > 0 && isFinite(+f.max) ? +f.max : null;
  if (max != null) filter.push("price:[.." + max + "]", "priceCurrency:USD");
  const sorts = { ending: "endingSoonest", bids: "endingSoonest", new: "newlyListed", low: "price", high: "-price", fit: "", glove: "" };   // fit: eBay's best match, then ours
  const drop = String(f.exclude || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  // Several players: "Michael Young, Jackson Chourio" (up to 5).
  const players = String(f.player || "").split(/[,;\n]+/).map(cleanBox).filter(Boolean).slice(0, 5);
  // "Ending soonest with bids": auctions somebody has already bid on. eBay can't filter on bid count, so we do.
  const bidsOnly = f.sort === "bids";
  const keep = (it) => (!bidsOnly || it.bids > 0) && (max == null || !(costOf(it) > max)) && !drop.some((w) => (it.title || "").toLowerCase().includes(w))
    && (f.parallel !== "numbered" || isNumbered(it.title));
  const net = f.net === "narrow" ? "narrow" : "broad";
  const fit = (it, player) => Object.assign(it, fitScore(it.title, { player, want, auto: f.auto, finds: it.finds || [] }), gloveScore(it.title, it.finds || [], { autoFormat: it.autoFormat || "" }));
  return { filters, extra, want, net, type, filter: filter.join(","), sort: f.sort in sorts ? sorts[f.sort] : "endingSoonest", players, keep, drop, fit, bidsOnly };
}
// "/25", "/199", "#'d to 50"; not years like "/2024".
export const isNumbered = (t) => /(\/\s?\d{1,4}\b(?<!\/(19|20)\d\d))|#'?d\b|\bnumbered\b/i.test(t || "");
export const aspectFilterFor = aspectFilter;

// One search from the filter boxes on the page. Several players run side by side and are merged.
export async function searchBoxes(env, f) {
  const p = searchPieces(f);
  const offset = Math.max(0, +f.offset || 0);
  // With bids only, read a bigger page: many auctions ending soon have no bids yet and get dropped.
  const limit = p.bidsOnly ? 200 : 50;
  const runs = (p.players.length ? p.players : [""]).map(async (player) => {
    const params = { category_ids: SPORTS_CARD_SINGLES, limit: String(limit), offset: String(offset), filter: p.filter };
    if (p.sort) params.sort = p.sort;
    const q = p.net === "broad" ? broadQuery(player, p.extra) : [player, p.extra].filter(Boolean).join(" ");
    if (q) params.q = q;
    const af = aspectFilter(p.filters); if (af) params.aspect_filter = af;
    params.fieldgroups = "MATCHING_ITEMS,ASPECT_REFINEMENTS";
    const j = await browse(env, params, { shipping: true });
    const list = (j.itemSummaries || []).filter((it) => !p.bidsOnly || (it.bidCount ?? 0) > 0);
    await Promise.all([fillMissingImages(env, list), readAutoFormat(env, params, p.filters, j, list)]);
    return { player, list, total: j.total ?? list.length, next: !!j.next };
  });
  const done = await Promise.all(runs);
  const real = await realPlayers(done.flatMap((r) => (r.player ? nearNames(r.list.map((it) => it.title), r.player) : [])));
  const seen = new Set();
  const items = [];
  for (const r of done) for (const it of r.list.map(summarize)) {
    if (seen.has(it.id) || !p.keep(it)) continue;
    if (p.net === "narrow" && !narrowKeep(it.title, r.player, p.want)) continue;
    seen.add(it.id);
    it.finds = titleFinds(it.title, r.player, real);
    items.push(p.fit(it, r.player));
  }
  if (done.length > 1 || f.sort === "fit" || f.sort === "glove") items.sort(sorter(f.sort));
  return { items, total: done.reduce((a, r) => a + r.total, 0), next: done.some((r) => r.next) ? offset + limit : null,
    withBids: p.bidsOnly, query: { players: p.players, extra: p.extra, filters: p.filters, type: p.type, net: p.net } };
}
// On-card vs sticker: search results don't carry item specifics, but the same search filtered by eBay's
// "Autograph Format" values says which listings sellers marked hard signed or sticker. At most two more
// searches, only when that item specific exists and something on the page is an auto.
const AUTO_TITLE = /\b(auto|autos|autograph|autographed|signed|rpa)\b/i;
async function readAutoFormat(env, params, filters, j, list) {
  if (!list.some((it) => AUTO_TITLE.test(it.title || ""))) return;
  const a = (j.refinement?.aspectDistributions || []).find((x) => /autograph format/i.test(x.localizedAspectName));
  if (!a) return;
  const values = (a.aspectValueDistributions || []).map((v) => v.localizedAspectValue);
  const groups = [values.filter((v) => /hard|on[- ]?card|in[- ]?person/i.test(v)), values.filter((v) => /sticker|label|cut/i.test(v))].filter((g) => g.length);
  const byId = new Map(list.map((it) => [it.itemId, it]));
  await Promise.all(groups.map(async (g) => {
    try {
      const k = { ...params, offset: "0", limit: "200", fieldgroups: "MATCHING_ITEMS" };
      k.aspect_filter = aspectFilter({ ...filters, [a.localizedAspectName]: g.map((v) => v.replace(/[{}|,]/g, " ")).join("|") });
      for (const it of (await browse(env, k)).itemSummaries || []) if (byId.has(it.itemId)) byId.get(it.itemId).autoFormat = g.join(" ");
    } catch {}
  }));
}

// What it costs to get the card: the bid or price, plus shipping when eBay says what that is.
export const costOf = (it) => (it.bid == null ? null : it.bid + (it.shipping || 0));

export const sorter = (s) => (a, b) =>
  s === "fit" ? (b.fit ?? 0) - (a.fit ?? 0) || String(a.endsAt || "9").localeCompare(String(b.endsAt || "9"))
  : s === "glove" ? (b.glove ?? 0) - (a.glove ?? 0) || (b.fit ?? 0) - (a.fit ?? 0)
  : s === "new" ? String(b.listedAt).localeCompare(String(a.listedAt))
  : s === "low" ? (costOf(a) ?? 1e9) - (costOf(b) ?? 1e9)
  : s === "high" ? (costOf(b) ?? 0) - (costOf(a) ?? 0)
  : String(a.endsAt || "9").localeCompare(String(b.endsAt || "9"));

// Spelling slips in a title that hide it from normal searches (shown as tags on each listing).
// real: names that belong to another player (realPlayers), so they aren't slips.
export function titleFinds(title, player, real = new Set()) {
  const out = [];
  if (player) {
    const typos = nameTypos(title, player);
    if (typos.length && !real.has(swapped(player, typos))) for (const t of typos) out.push({ kind: "typo", text: "Name misspelled: \u201c" + t.wrong + "\u201d" });
    if (nameJoined(title, player)) out.push({ kind: "typo", text: "Name run together" });
  }
  for (const t of hobbyTypos(title, nameParts(player || ""))) out.push({ kind: "typo", text: "\u201c" + t.wrong + "\u201d for " + t.right });
  return out;
}

// Search results sometimes leave the photo out; the full listing (getItems, 20 at a time) has it.
export async function fillMissingImages(env, list) {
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
// Every result is checked against the seller name: if eBay ignores the seller filter (it has, returning all
// 140 million listings in the category), the other sellers' items are dropped and `ignored` comes back true.
export async function sellerListings(env, seller) {
  const out = [];
  const mine = (it) => (it.seller?.username || "").toLowerCase() === String(seller).toLowerCase();
  let ignored = false;
  for (let offset = 0; offset < 1000; offset += 200) {
    const j = await browse(env, { category_ids: SPORTS_MEM, filter: "sellers:{" + seller + "}", sort: "newlyListed", limit: "200", offset: String(offset) });
    const all = j.itemSummaries || [];
    const list = all.filter(mine);
    if (list.length < all.length) { ignored = true; if (!list.length) break; }
    await fillMissingImages(env, list);
    out.push(...list.map(summarize));
    if (!j.next || !all.length || ignored) break;
  }
  return { items: out, total: out.length, ignored };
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
// A sport named in the title wins over a brand: "2024 Topps Heritage Football" is football, though Heritage is mostly baseball.
export const sportFromTitle = (t) => (/\bbaseball\b/i.test(t || "") ? "baseball"
  : (SHOP_SPORTS.slice(1).find((s) => s.title.test(t || "")) || SHOP_SPORTS.find((s) => s.title.test(t || "")) || {}).key || "");
export const sportFromAspect = (v) => (v ? (SHOP_SPORTS.find((s) => s.aspect.test(v)) || {}).key || "other" : "");

// What only the full listing says, for the For Sale page: sport, player, shipping cost, condition.
// One request per eBay item number (eBay's 20-at-a-time getItems is only open to select partners).
// Returns { itemNumber: { sport, player, shipping, shipType, condition } }, with {} for a listing eBay can't show
// this way (one with variations, or just ended). A request that fails for any other reason is left out, to ask again.
// eBay leaves shipping out without a buyer location, so this asks as a buyer in the middle of the country. A cost
// that depends on the ZIP is not kept: it would be wrong for everyone else.
export async function listingDetails(env, ids) {
  const out = {}, token = ids.length ? await appToken(env) : "";
  const one = async (id) => {
    try {
      const r = await fetch("https://api.ebay.com/buy/browse/v1/item/get_item_by_legacy_id?legacy_item_id=" + id, {
        headers: { authorization: "Bearer " + token, "X-EBAY-C-MARKETPLACE-ID": "EBAY_US", ...MIDDLE } });
      if (r.status === 400 || r.status === 404) { out[id] = {}; return; }
      if (!r.ok) return;
      const it = await r.json();
      const a = (n) => (it.localizedAspects || []).find((x) => x.name === n)?.value || "";
      const s = it.shippingOptions?.[0], type = s?.shippingCostType || "", cost = s?.shippingCost?.value;
      out[id] = { sport: sportFromAspect(a("Sport")), player: a("Player/Athlete") || a("Player"),
        shipping: cost != null && !/calculated/i.test(type) ? +cost : null, shipType: type, condition: it.condition || "" };
    } catch {}
  };
  for (let i = 0; i < ids.length; i += 6) await Promise.all(ids.slice(i, i + 6).map(one));   // Cloudflare runs six at a time
  return out;
}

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
