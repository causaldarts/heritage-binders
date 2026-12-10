// Comps for one auction: the same card (player, set, number, auto) across every parallel,
// from live eBay listings, plus links to eBay's sold results. Asking prices, not sales:
// eBay only offers sold prices through its limited-release Marketplace Insights API.
import { SPORTS_CARD_SINGLES, ebayGet, bigImage } from "./ebay.js";

const COLORS = ["superfractor", "gold", "orange", "red", "black", "purple", "blue", "green", "aqua", "yellow", "pink", "sky blue", "fuchsia", "rose gold", "sapphire", "atomic", "x-fractor", "xfractor", "mojo", "lava", "shimmer", "wave", "speckle", "mini-diamond", "geometric", "lunar", "raywave", "printing plate"];
// A readable parallel label from a listing title: colours/patterns + refractor + serial number.
export function parallelOf(title) {
  const t = " " + String(title || "").toLowerCase().replace(/[^\w/ -]/g, " ") + " ";
  const found = [];
  for (const c of COLORS) if (t.includes(" " + c + " ") || t.includes(" " + c + "s ") || t.includes(" " + c + "-")) {
    if (!found.some((f) => f.includes(c) || c.includes(f))) found.push(c);
  }
  const serial = (t.match(/\/\s?(\d{1,4})\b/) || [])[1];
  const refr = /refractor|\bref\b/.test(t);
  const parts = found.map((w) => w.replace(/\b\w/g, (m) => m.toUpperCase()));
  if (refr && !parts.some((p) => /fractor/i.test(p))) parts.push("Refractor");
  if (serial && !/^(20\d\d|19\d\d)$/.test(serial)) parts.push("/" + serial);
  return parts.length ? parts.join(" ") : "Base";
}
export function gradeOf(title) {
  const m = String(title || "").match(/\b(PSA|BGS|SGC|CGC|CSG|TAG)\s?(10|9\.5|9|8\.5|8|7)\b/i);
  return m ? m[1].toUpperCase() + " " + m[2] : "";
}
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const aspect = (item, ...names) => {
  for (const n of names) {
    const a = (item.localizedAspects || []).find((x) => x.name.toLowerCase() === n.toLowerCase());
    if (a && a.value) return a.value;
  }
  return "";
};

export async function compsFor(env, itemId) {
  const item = await ebayGet(env, "/buy/browse/v1/item/" + encodeURIComponent(itemId));
  const card = {
    title: item.title,
    player: aspect(item, "Player/Athlete", "Player"),
    set: aspect(item, "Set"),
    season: aspect(item, "Season", "Year Manufactured"),
    number: aspect(item, "Card Number"),
    autographed: /^yes/i.test(aspect(item, "Autographed")) || /\bauto/i.test(item.title || ""),
    parallel: aspect(item, "Parallel/Variety") || parallelOf(item.title),
    grade: gradeOf(item.title),
  };
  // Same card, any parallel: player + set (+ auto) as eBay filters, card number in the words.
  const filters = {};
  if (card.player) filters["Player/Athlete"] = card.player;
  if (card.set) filters["Set"] = card.set;
  if (card.autographed) filters["Autographed"] = "Yes";
  const clean = (v) => String(v).replace(/[{}|,]/g, " ").trim();
  const params = {
    category_ids: SPORTS_CARD_SINGLES,
    limit: "150",
    filter: "buyingOptions:{FIXED_PRICE|AUCTION},priceCurrency:USD",
  };
  // Card numbers are often missing from titles, so they are not required; with no player on the
  // listing, fall back to the opening words of its title.
  const q = card.player ? "" : String(item.title || "").split(/\s+/).slice(0, 6).join(" ");
  if (q) params.q = q;
  if (Object.keys(filters).length) params.aspect_filter = "categoryId:" + SPORTS_CARD_SINGLES + "," + Object.entries(filters).map(([k, v]) => clean(k) + ":{" + clean(v) + "}").join(",");
  const j = await ebayGet(env, "/buy/browse/v1/item_summary/search?" + new URLSearchParams(params));
  const listings = (j.itemSummaries || []).filter((it) => it.itemId !== item.itemId).map((it) => {
    const auction = (it.buyingOptions || []).includes("AUCTION") && !(it.buyingOptions || []).includes("FIXED_PRICE");
    const p = auction ? (it.currentBidPrice || it.price) : it.price;
    return {
      id: it.itemId, title: it.title, url: it.itemWebUrl,
      image: bigImage(it.image?.imageUrl || it.thumbnailImages?.[0]?.imageUrl || ""),
      price: p?.value != null ? +p.value : null, auction, bids: it.bidCount ?? 0, endsAt: it.itemEndDate || null,
      parallel: parallelOf(it.title), grade: gradeOf(it.title),
    };
  }).filter((l) => l.price != null);
  // One row per parallel (raw and graded kept apart), cheapest first within the row.
  const groups = {};
  for (const l of listings) {
    const key = l.parallel + (l.grade ? " · " + l.grade : "");
    (groups[key] ||= { parallel: l.parallel, grade: l.grade, bin: [], auctions: [] })[l.auction ? "auctions" : "bin"].push(l.price);
  }
  const rows = Object.entries(groups).map(([key, g]) => ({
    key, parallel: g.parallel, grade: g.grade,
    count: g.bin.length + g.auctions.length,
    lowAsk: g.bin.length ? Math.min(...g.bin) : null,
    medianAsk: median(g.bin),
    topBid: g.auctions.length ? Math.max(...g.auctions) : null,
  })).sort((a, b) => (a.grade ? 1 : 0) - (b.grade ? 1 : 0) || (a.medianAsk ?? a.topBid ?? 1e9) - (b.medianAsk ?? b.topBid ?? 1e9));
  const soldWords = [card.player, card.set.includes(card.season) ? "" : card.season, card.set, card.autographed ? "auto" : ""].filter(Boolean).join(" ") || item.title;
  const sold = (extra) => "https://www.ebay.com/sch/i.html?" + new URLSearchParams({ _nkw: [soldWords, extra].filter(Boolean).join(" "), _sacat: SPORTS_CARD_SINGLES, LH_Sold: "1", LH_Complete: "1" });
  return {
    card, rows, listings: listings.sort((a, b) => a.price - b.price),
    links: {
      soldAll: sold(""),
      soldParallel: card.parallel && card.parallel !== "Base" ? sold(card.parallel) : null,
    },
  };
}
