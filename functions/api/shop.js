// Public "For sale" page: everything the owner has live on eBay, for anyone (no sign-in).
// GET /api/shop -> { items: [...], total, at, seller, sold, featured: [eBay item numbers] }
// POST /api/shop { featured: [...] } (owner) sets the Featured cards shown above the rest.
// Whose listings: the EBAY_SELLER setting (an eBay user name) if set; otherwise the eBay account
// connected on /consign (looked up once and remembered). Results are kept for 10 minutes; after that the
// saved list still answers at once (refreshing: true) while one request reads eBay again in the background.
import { json, getDoc, putDoc, isOwner } from "../_lib/auth.js";
import { ebayProblem, listingDetails, sellerListings, sellerSports, sportFromTitle } from "../_lib/ebay.js";
import { ebayUserId, ownShopListings } from "../_lib/consign.js";

const CACHE_KEY = "shop/listings";
const LOCK_KEY = "shop/refreshing";
const FRESH = 10 * 60e3;
const USABLE = 24 * 36e5;   // a list older than this is too old to show while refreshing: wait for eBay instead
const LOCK = 60e3;

// True for one caller a minute, so a busy moment starts one eBay refresh and not one per visitor.
async function claimRefresh(env) {
  const now = Date.now();
  const r = await env.DB.prepare(`INSERT INTO docs (k, v, updated) VALUES (?, '{}', ?)
    ON CONFLICT(k) DO UPDATE SET updated = excluded.updated WHERE docs.updated < ?`).bind(LOCK_KEY, now, now - LOCK).run();
  return r.meta.changes > 0;
}

async function sellerName(env) {
  if (env.EBAY_SELLER) return String(env.EBAY_SELLER).trim();
  return ebayUserId(env).catch(() => "");
}

// Only what the page shows: no seller feedback, location or watcher counts.
const publicItem = (it) => ({
  id: it.id, title: it.title, url: it.url, image: it.image, auction: it.auction, buyNow: it.buyNow,
  bestOffer: it.bestOffer, price: it.bid, currency: it.currency, binPrice: it.binPrice, bids: it.bids,
  endsAt: it.endsAt, listedAt: it.listedAt, shipping: it.shipping, shipType: it.shipType, condition: it.condition, player: it.player || "",
});
const legacyId = (id) => String(id || "").split("|")[1] || String(id || "");

// Recently sold, for the bottom of the page: title, price and date only (what eBay shows anyone anyway).
// Comes from the sales the /consign sync records; empty until eBay is connected there.
async function recentSold(env) {
  if (!env.DB) return [];
  try {
    const rows = (await env.DB.prepare(
      "SELECT item_id, title, image, sale, sold_at FROM cs_ebay WHERE state = 'sold' AND sale > 0 AND sold_at IS NOT NULL ORDER BY sold_at DESC LIMIT 12").all()).results;
    return rows.map((r) => ({ id: r.item_id, title: r.title, image: r.image || "", price: r.sale / 100, soldAt: new Date(r.sold_at).toISOString(),
      url: "https://www.ebay.com/itm/" + r.item_id }));
  } catch { return []; }
}

// Sport, player and shipping cost come from each full listing. They're kept apart from the 10-minute list and read
// again after two days, so a refresh only asks eBay about new cards: 36 a time, since each is its own request and
// Cloudflare allows about 50 a visit. While some are still waiting the list counts as old after a minute, not ten.
const DETAILS_KEY = "shop/details";
const DETAILS_FRESH = 48 * 36e5, DETAILS_MAX = 36;
async function details(env, items) {
  const saved = (await getDoc(env, DETAILS_KEY).catch(() => null)) || {}, now = Date.now(), keep = {};
  const ids = items.map((it) => legacyId(it.id)).filter((x) => /^\d+$/.test(x));
  for (const id of ids) if (saved[id]) keep[id] = saved[id];
  // New cards first, then the ones read longest ago.
  const due = ids.filter((id) => !keep[id] || now - keep[id].at > DETAILS_FRESH).sort((a, b) => (keep[a]?.at || 0) - (keep[b]?.at || 0));
  const ask = due.slice(0, DETAILS_MAX);
  let answered = 0;
  if (ask.length) {
    const got = await listingDetails(env, ask);
    for (const id of ask) if (got[id]) { keep[id] = { ...got[id], at: now }; answered++; }
    await putDoc(env, DETAILS_KEY, keep);
  }
  return { keep, filling: answered > 0 && due.length > ask.length };
}

// Featured cards: the owner picks them on /shop when signed in. Kept apart from the 10-minute eBay list so a
// change shows at once. Stored as eBay item numbers, in the owner's order; ones that sell or end just drop out.
const FEATURED_KEY = "shop/featured";
const MAX_FEATURED = 12;
const featuredIds = async (env) => ((await getDoc(env, FEATURED_KEY)) || {}).ids || [];

const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json",
  "cache-control": body.refreshing ? "no-store" : "public, max-age=120" } });

// POST /api/shop { featured: ["<eBay item number>", ...] }  (owner only) -> { featured }
export async function onRequestPost({ request, env }) {
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  let body = {}; try { body = await request.json(); } catch {}
  const ids = [...new Set((Array.isArray(body.featured) ? body.featured : []).map((x) => legacyId(x)).filter((x) => /^\d{6,20}$/.test(x)))].slice(0, MAX_FEATURED);
  await putDoc(env, FEATURED_KEY, { ids, at: Date.now() });
  return json({ featured: ids });
}

export async function onRequestGet(ctx) {
  if (ebayProblem(ctx.env)) return json({ error: "The shop isn't set up yet.", items: [] }, 503);
  const [doc, featured] = await Promise.all([listings(ctx), featuredIds(ctx.env)]);
  if (doc.error) return json({ error: doc.error, items: [] }, doc.status);
  const live = new Set((doc.items || []).map((it) => legacyId(it.id)));
  return reply({ ...doc, featured: featured.filter((id) => live.has(id)) });
}

async function listings({ env, waitUntil }) {
  const cached = await getDoc(env, CACHE_KEY);
  const age = cached ? Date.now() - cached.at : Infinity;
  if (age < (cached?.filling ? LOCK : FRESH)) return cached;
  if (age < USABLE) {
    if (await claimRefresh(env).catch(() => false)) waitUntil(refresh(env, cached));
    return { ...cached, refreshing: true };
  }
  return refresh(env, cached);
}

// Reads eBay and saves the list. Returns the list, or { error, status } when there is nothing to show.
async function refresh(env, cached) {
  try {
    const seller = await sellerName(env);
    if (!seller) return { error: "The shop isn't set up yet.", status: 503 };
    let { items, total, ignored } = await sellerListings(env, seller);
    // eBay's search wouldn't narrow to this seller: read the live listings from the connected account instead.
    if (ignored) {
      const own = await ownShopListings(env).catch(() => null);
      if (own) { items = own; total = own.length; }
    }
    // eBay's Sport lookup uses the same seller filter: when that filter is ignored it would page through
    // every seller's cards (dozens of slow calls), so the title alone decides the sport then.
    const sports = ignored ? {} : await sellerSports(env, seller).catch(() => ({}));
    const { keep: more, filling } = await details(env, items).catch(() => ({ keep: {}, filling: false }));
    for (const it of items) {
      const d = more[legacyId(it.id)];
      if (d) Object.assign(it, { player: d.player, shipping: it.shipping ?? d.shipping, shipType: it.shipType || d.shipType, condition: it.condition || d.condition });
    }
    const sold = await recentSold(env);
    const doc = { at: Date.now(), seller, total, sold, filling,
      items: items.map((it) => ({ ...publicItem(it), sport: more[legacyId(it.id)]?.sport || sports[legacyId(it.id)] || sportFromTitle(it.title) || "other" })) };
    await putDoc(env, CACHE_KEY, doc);
    return doc;
  } catch (e) {
    // eBay hiccup: show the last good list rather than an empty shop.
    if (cached) return { ...cached, stale: true };
    return { error: "Couldn't reach eBay just now.", status: 500 };
  }
}
