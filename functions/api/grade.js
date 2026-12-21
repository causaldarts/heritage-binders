// "Grade or skip" card lookup, for the /grade calculator. Signed-in only (owner, friends, guests),
// because SportsCardsPro and eBay both limit how many calls the site may make.
//
// GET /api/grade?q=<eBay link or card name>   (or ?id=<SportsCardsPro product id> to pick another match) ->
//   { query, listing: { title, price, url, grade } | null, card: { id, name, set, url } | null, alternatives: [...],
//     prices: { raw, psa10, psa9, psa8, bgs10, sgc10 }, volume, source: "sportscardspro" | "ebay", note, soldLinks }
//
// Prices come from SportsCardsPro, whose numbers are built from sold eBay sales: ungraded, grade 8, grade 9
// and PSA 10. It needs a paid SportsCardsPro subscription; its API token goes in the Cloudflare secret
// SPORTSCARDSPRO_TOKEN and is only ever sent from here. Without it, the page falls back to the middle
// asking price of live eBay listings (asks, not sales).
//
// An eBay link is read with the Browse API: its item specifics (or title) become the search, and its
// price is offered as the purchase price.
import { json, getDoc, putDoc, whoIs } from "../_lib/auth.js";
import { SPORTS_CARD_SINGLES, ebayGet, ebayProblem } from "../_lib/ebay.js";
import { gradeOf } from "../_lib/comps.js";
import { norm, words } from "../_lib/typos.js";

const SCP = "https://www.sportscardspro.com/api";
const FRESH = 12 * 3600e3;                  // a lookup is reused for 12 hours

const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = (n) => (n == null ? null : Math.round(n * 100) / 100);
const cents = (v) => (v == null || v === "" || !isFinite(+v) || +v <= 0 ? null : round(+v / 100));
const LOOSE = new Set(["the", "card", "rc", "rookie", "base", "psa", "raw", "and", "of", "sp", "ssp", "mint", "gem", "nm", "mt"]);
const GRADED = /\b(psa|bgs|sgc|cgc|csg|tag|hga|beckett|graded|slab|slabbed)\b/i;
const NOT_A_SINGLE = /\b(lot|lots|break|pick your|you pick|choose|complete set|team set|box|pack|case|reprint|custom|digital|repack)\b/i;

// ---------- eBay link ----------
// www.ebay.com/itm/<number>, /itm/<slug>/<number>, ?item=<number>, or an ebay.us / ebay.io share link.
export async function itemNumberFrom(text) {
  const s = String(text || "").trim();
  if (!/^https?:\/\//i.test(s)) return null;
  let u; try { u = new URL(s); } catch { return null; }
  if (/(^|\.)ebay\.(io|us)$/i.test(u.hostname)) {
    try {
      const r = await fetch(u.href, { redirect: "manual" });
      const to = r.headers.get("location");
      if (to) u = new URL(to, u);
    } catch { return null; }
  }
  if (!/(^|\.)ebay\.[a-z.]+$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/\/itm\/(?:[^/]+\/)?(\d{9,15})/) || [null, u.searchParams.get("item")];
  return m[1] && /^\d{9,15}$/.test(m[1]) ? m[1] : null;
}
const aspectOf = (item, ...names) => {
  for (const n of names) {
    const a = (item.localizedAspects || []).find((x) => x.name.toLowerCase() === n.toLowerCase());
    if (a && a.value) return a.value;
  }
  return "";
};
// A listing title cut down to the words that name the card.
export const cleanTitle = (t) => String(t || "").replace(/\b(PSA|BGS|SGC|CGC)\s?\d+(\.5)?\b/gi, " ")
  .replace(/\b(rc|rookie|card|gem|mint|nm|mt|hot|invest|look|wow|l@@k)\b/gi, " ").replace(/[^\w#/ .'-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 90);
async function listingFor(env, number) {
  const it = await ebayGet(env, "/buy/browse/v1/item/get_item_by_legacy_id?legacy_item_id=" + number);
  const year = aspectOf(it, "Season", "Year Manufactured");
  const set = aspectOf(it, "Set");
  const player = aspectOf(it, "Player/Athlete", "Player");
  const num = aspectOf(it, "Card Number").replace(/^#/, "");
  const par = aspectOf(it, "Parallel/Variety");
  const fromAspects = [year && !set.includes(year) ? year : "", set, player, num && "#" + num,
    par && !/^(base|none|n\/a|no)$/i.test(par) ? par : ""].filter(Boolean).join(" ");
  const p = it.currentBidPrice || it.price;
  return {
    title: it.title || "", url: it.itemWebUrl || "https://www.ebay.com/itm/" + number,
    price: p?.value != null ? +p.value : null, grade: gradeOf(it.title),
    search: player && set ? fromAspects : cleanTitle(it.title),
  };
}

// ---------- SportsCardsPro ----------
async function scp(env, path, params) {
  const r = await fetch(SCP + path + "?" + new URLSearchParams({ t: env.SPORTSCARDSPRO_TOKEN, ...params }), { headers: { accept: "application/json" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.status === "error") throw new Error("SportsCardsPro said no (" + r.status + ")" + (j["error-message"] ? ": " + j["error-message"] : ""));
  return j;
}
const scpCard = (p) => ({
  id: String(p.id), name: p["product-name"] || "", set: p["console-name"] || "",
  url: "https://www.sportscardspro.com/search-products?type=prices&q=" + encodeURIComponent((p["console-name"] || "") + " " + (p["product-name"] || "")),
});
const scpPrices = (p) => ({
  raw: cents(p["loose-price"]), psa10: cents(p["manual-only-price"]), psa9: cents(p["graded-price"]), psa8: cents(p["new-price"]),
  bgs10: cents(p["bgs-10-price"]), sgc10: cents(p["condition-18-price"]),
});
// How well a product fits what was typed: the share of typed words found in its set and name. A card
// number counts extra when it matches and costs when the product has a different one, and so does a parallel
// nobody typed.
export function fitOf(q, p) {
  const want = words(q).filter((w) => !LOOSE.has(w));
  if (!want.length) return 0;
  const have = " " + norm((p["console-name"] || "") + " " + (p["product-name"] || "")) + " ";
  let hit = 0;
  for (const w of want) if (have.includes(" " + w + " ")) hit += 1;
  const qn = (String(q).match(/#\s?([\w-]+)/) || [])[1], pn = (String(p["product-name"] || "").match(/#\s?([\w-]+)/) || [])[1];
  let score = hit / want.length;
  if (qn && pn) score += qn.toLowerCase() === pn.toLowerCase() ? 0.5 : -0.5;
  // A parallel in brackets ("[Refractor]") that wasn't typed means a different card than the base one.
  const typed = " " + norm(q) + " ";
  const extra = words((String(p["product-name"] || "").match(/\[([^\]]+)\]/) || [])[1] || "").filter((w) => !typed.includes(" " + w + " "));
  if (extra.length) score -= 0.25;
  return score;
}
async function fromScp(env, q, id) {
  if (id) {
    const p = await scp(env, "/product", { id });
    return { card: scpCard(p), prices: scpPrices(p), volume: +p["sales-volume"] || null, alternatives: [] };
  }
  const j = await scp(env, "/products", { q: q.slice(0, 120) });
  const list = (j.products || []).map((p) => ({ p, fit: fitOf(q, p) })).sort((a, b) => b.fit - a.fit);
  if (!list.length || list[0].fit < 0.5) return { card: null, prices: null, alternatives: list.slice(0, 5).map((x) => scpCard(x.p)) };
  const top = list[0].p;
  // Search results may leave prices out; ask for the chosen card by id when they do.
  const full = top["loose-price"] !== undefined || top["graded-price"] !== undefined ? top : await scp(env, "/product", { id: top.id });
  return { card: scpCard(full), prices: scpPrices(full), volume: +full["sales-volume"] || null, alternatives: list.slice(1, 5).map((x) => scpCard(x.p)) };
}

// ---------- eBay asks (when there's no SportsCardsPro token) ----------
async function fromEbayAsks(env, q) {
  const need = words(q).filter((w) => !LOOSE.has(w));
  const j = await ebayGet(env, "/buy/browse/v1/item_summary/search?" + new URLSearchParams({
    q: q.slice(0, 100), category_ids: SPORTS_CARD_SINGLES, limit: "200", filter: "buyingOptions:{FIXED_PRICE|AUCTION},priceCurrency:USD",
  }));
  const t = (s) => " " + norm(s) + " ";
  const listings = (j.itemSummaries || []).map((it) => {
    const fixed = (it.buyingOptions || []).includes("FIXED_PRICE");
    const p = fixed ? it.price : (it.currentBidPrice || it.price);
    return { title: it.title || "", price: p?.value != null ? +p.value : null, priced: fixed || (it.bidCount ?? 0) > 0 };
  }).filter((l) => l.price != null && l.priced && !NOT_A_SINGLE.test(l.title) && need.every((w) => t(l.title).includes(" " + w + " ")));
  const pick = (f) => round(median(listings.filter((l) => f(l.title)).map((l) => l.price)));
  return {
    found: listings.length,
    prices: { raw: pick((s) => !GRADED.test(s)), psa10: pick((s) => gradeOf(s) === "PSA 10"), psa9: pick((s) => gradeOf(s) === "PSA 9"),
      psa8: pick((s) => /^PSA (8\.5|8|7)$/.test(gradeOf(s))) },
  };
}

export async function onRequestGet({ request, env }) {
  if (!(await whoIs(request, env))) return json({ error: "Sign in to look cards up. You can still type the numbers in yourself." }, 401);
  const url = new URL(request.url);
  const raw = String(url.searchParams.get("q") || "").replace(/\s+/g, " ").trim().slice(0, 400);
  const id = String(url.searchParams.get("id") || "").replace(/\D/g, "").slice(0, 12);
  try {
    const key = "grade/v2/" + (id ? "id/" + id : norm(raw).slice(0, 200));
    const c = await getDoc(env, key);
    if (c && c.at > Date.now() - FRESH) return json(c.v);

    let listing = null, q = raw;
    const number = id ? null : await itemNumberFrom(raw);
    if (number) {
      const problem = ebayProblem(env);
      if (problem) return json({ error: problem }, 503);
      listing = await listingFor(env, number);
      q = listing.search;
    } else if (/^https?:\/\//i.test(raw)) {
      return json({ error: "That link isn't an eBay listing. Paste a link to one card on eBay, or type the card." }, 400);
    }
    if (!id && words(q).length < 2) return json({ error: "Type a bit more: the year, set and player at least." }, 400);

    let out;
    if (env.SPORTSCARDSPRO_TOKEN) {
      out = { source: "sportscardspro", ...(await fromScp(env, q, id)) };
      if (!out.card) out.note = "SportsCardsPro has no close match. Pick one below or type the card a different way.";
    } else {
      const problem = ebayProblem(env);
      if (problem) return json({ error: problem }, 503);
      out = { source: "ebay", card: null, alternatives: [], ...(await fromEbayAsks(env, q)),
        note: "No SportsCardsPro token on the site yet, so these are the middle asking prices on live eBay listings, which run above sales." };
    }
    const sq = encodeURIComponent(out.card ? out.card.set.replace(/^\w+ Cards /i, "") + " " + out.card.name : q);
    out = { query: q, listing, ...out,
      soldLinks: [
        { title: "eBay sold, raw", url: `https://www.ebay.com/sch/i.html?_nkw=${sq}+-psa+-bgs+-sgc&_sacat=${SPORTS_CARD_SINGLES}&LH_Sold=1&LH_Complete=1` },
        { title: "eBay sold, PSA 10", url: `https://www.ebay.com/sch/i.html?_nkw=${sq}+psa+10&_sacat=${SPORTS_CARD_SINGLES}&LH_Sold=1&LH_Complete=1` },
        { title: "130point", url: `https://130point.com/sales/?search=${sq}` },
      ] };
    await putDoc(env, key, { v: out, at: Date.now() });
    return json(out);
  } catch (e) {
    return json({ error: e.message || "Lookup failed" }, 502);
  }
}
