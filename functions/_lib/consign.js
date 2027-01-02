// Consignment tracker: friends' cards, eBay sync, payouts.
// Money is kept in whole cents. A friend's payout on a sale = (sale - fees) - the owner's cut.
// The owner's cut is a % of the net (sale - fees). By default it follows the standard tiers below, picked by the
// sale price; a friend or a card can instead have a flat %. In the database rate = -1 (TIERED) means "standard tiers".
//
// eBay sync needs a one-time eBay sign-in by the seller (user token), because sales and fees are private:
//   EBAY_CLIENT_ID, EBAY_CLIENT_SECRET  (already set for Auction Watch)
//   EBAY_RUNAME                         (the "RuName" from developer.ebay.com > User Tokens; not a secret)
// The refresh token eBay hands back is kept in the private D1 database, never in this repo.
import { getDoc, putDoc, same, sign } from "./auth.js";
import { browse, SPORTS_CARD_SINGLES } from "./ebay.js";
import { unsell } from "./owned.js";
import { browseListing, warmUp } from "./listing.js";
import { checkStatus, compareListings, either, forgetChecks, newListings, SHUTOFF } from "./ebaynew.js";

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const newId = (n = 9) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export const newLink = () => newId(18);             // 144 random bits: the friend's private link
// A friend's sign-in code: 8 characters a person can read out and type (no 0/O, 1/I/L). Shown as ABCD-EFGH.
const LOGIN_ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const newLogin = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => LOGIN_ABC[b % LOGIN_ABC.length]).join("");
const cents = (v) => (v === "" || v == null || !isFinite(+v) ? null : Math.round(+v * 100));
export { cents };

// ---------- tables ----------
let ready = false;
export async function cdb(env) {
  if (ready) return env.DB;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cs_friends (id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT UNIQUE NOT NULL,
      link TEXT UNIQUE NOT NULL, rate REAL NOT NULL DEFAULT 20, venmo TEXT, created INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cs_items (id TEXT PRIMARY KEY, friend_id TEXT NOT NULL, title TEXT NOT NULL,
      image TEXT, url TEXT, platform TEXT NOT NULL DEFAULT 'ebay', ebay_id TEXT, status TEXT NOT NULL DEFAULT 'holding',
      list_price INTEGER, sale INTEGER, fees INTEGER, rate REAL, sold_at INTEGER, order_id TEXT, payout_id TEXT,
      note TEXT, added INTEGER, updated INTEGER)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS cs_items_friend ON cs_items(friend_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS cs_items_ebay ON cs_items(ebay_id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cs_payouts (id TEXT PRIMARY KEY, friend_id TEXT NOT NULL, amount INTEGER NOT NULL,
      paid_at INTEGER NOT NULL, method TEXT, note TEXT)`),
    // Every listing of the owner's that the sync has seen, so new ones can be linked to a friend.
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cs_ebay (item_id TEXT PRIMARY KEY, title TEXT, image TEXT, url TEXT, price INTEGER,
      sku TEXT, state TEXT, sale INTEGER, fees INTEGER, sold_at INTEGER, order_id TEXT, hidden INTEGER DEFAULT 0,
      first_seen INTEGER, last_seen INTEGER)`),
    // Each time a friend accepts the consignment agreement: the exact words they saw, the name they typed, when.
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cs_agreements (id TEXT PRIMARY KEY, friend_id TEXT NOT NULL, version TEXT NOT NULL,
      terms TEXT NOT NULL, name TEXT NOT NULL, accepted_at INTEGER NOT NULL, via TEXT)`),
  ]);
  // Added later: each friend's sign-in code. Friends from before get one the first time /consign loads.
  try { await env.DB.prepare("ALTER TABLE cs_friends ADD COLUMN login TEXT").run(); } catch {}
  // Added later: the sport of each eBay listing ('' = not one of the sport rules, NULL = not checked yet).
  try { await env.DB.prepare("ALTER TABLE cs_ebay ADD COLUMN sport TEXT").run(); } catch {}
  // Added later: 1 = a sale brought in by the whole-year eBay import.
  try { await env.DB.prepare("ALTER TABLE cs_items ADD COLUMN imported INTEGER").run(); } catch {}
  // Added later: 1 = paid out before the $1 floor existed, so it keeps the split it was paid on.
  // Once: for each payment already recorded, keep the old split on its cards when the amount sent matches the
  // old split better than the new one (a payment made after the floor, for the floor amount, keeps the new one).
  try { await env.DB.prepare("ALTER TABLE cs_items ADD COLUMN old_split INTEGER").run(); } catch {}
  // Added later: cards sold together as one lot. The cut is worked out once on the whole lot and each card keeps its share.
  for (const col of ["lot_id TEXT", "lot_size INTEGER", "lot_sale INTEGER", "lot_cut INTEGER", "lot_pct REAL", "cut_fixed INTEGER"])
    try { await env.DB.prepare("ALTER TABLE cs_items ADD COLUMN " + col).run(); } catch {}
  // Added later (Jan 2027): shipping the buyer paid and the label the owner bought. Both stay out of the friend's split:
  // the owner keeps what shipping nets (or covers what it loses).
  for (const col of ["ship_paid INTEGER", "ship_label INTEGER"])
    try { await env.DB.prepare("ALTER TABLE cs_items ADD COLUMN " + col).run(); } catch {}
  try { await env.DB.prepare("ALTER TABLE cs_ebay ADD COLUMN ship_paid INTEGER").run(); } catch {}
  if (!(await getDoc(env, OLD_SPLIT_KEY))) {
    const pays = (await env.DB.prepare("SELECT id, amount FROM cs_payouts").all()).results;
    const flag = [];
    for (const p of pays) {
      const its = (await env.DB.prepare("SELECT * FROM cs_items WHERE payout_id = ?").bind(p.id).all()).results;
      let oldSum = 0, newSum = 0;
      for (const it of its) {
        const net = it.sale - (it.fees || 0);
        oldSum += net - cutOfBeforeFloor(it.sale, net, it.rate).cut;
        newSum += net - cutOf(it.sale, net, it.rate, it.sold_at).cut;
      }
      if (oldSum !== newSum && Math.abs(p.amount - oldSum) <= Math.abs(p.amount - newSum))
        for (const it of its) flag.push(env.DB.prepare("UPDATE cs_items SET old_split = 1 WHERE id = ?").bind(it.id));
    }
    if (flag.length) await env.DB.batch(flag);
    await putDoc(env, OLD_SPLIT_KEY, { at: Date.now() });
  }
  await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS cs_friends_login ON cs_friends(login)").run();
  // Once, when tiers arrived (Dec 2026): friends on the old 20% default, and their unsold cards, move to the tiers.
  // Cards already sold keep the 20% they sold under.
  if (!(await getDoc(env, TIERS_KEY))) {
    await env.DB.batch([
      env.DB.prepare("UPDATE cs_items SET rate = ? WHERE status != 'sold' AND (rate = 20 OR rate IS NULL) AND friend_id IN (SELECT id FROM cs_friends WHERE rate = 20)").bind(TIERED),
      env.DB.prepare("UPDATE cs_friends SET rate = ? WHERE rate = 20").bind(TIERED),
    ]);
    await putDoc(env, TIERS_KEY, { at: Date.now() });
  }
  ready = true;
  return env.DB;
}

// ---------- money ----------
const TIERS_KEY = "consign/tiers-v1";
export const TIERED = -1;
// Standard tiers, picked by the sale price (cents). min: the least the owner takes on a sale in that tier.
// Since Jan 2 2027: $1 or 20%, whichever is more, under $250. The owner always gets the $1 (or all of it, if a card
// brings in less than $1 after fees), so there's no friend floor on these.
export const TIERS = [
  { under: 25000, pct: 20, min: 100 },  // under $250: 20%, at least $1
  { under: 100000, pct: 15 },           // $250 to $999.99
  { under: null, pct: 10 },             // $1,000 and up
];
export const TIERS_V2_FROM = Date.UTC(2027, 0, 2, 6, 0);   // midnight Central, Jan 2 2027
// The tiers before that (Dec 11 2026 to Jan 1 2027), with the friend's $1 floor. Sales from then keep them.
const TIERS_OLD = [
  { under: 5000, pct: 25, min: 150 },   // under $50: 25%, at least $1.50
  { under: 25000, pct: 20 },            // $50 to $249.99
  { under: 100000, pct: 15 },           // $250 to $999.99
  { under: null, pct: 10 },             // $1,000 and up
];
const newTerms = (soldAt) => soldAt == null || soldAt >= TIERS_V2_FROM;
export const isTiered = (rate) => rate == null || +rate < 0;
// A stored or submitted rate: "tiers" (or -1) means the standard tiers, a number is a flat %, blank keeps the fallback.
export function parseRate(v, fallback) {
  if (v === "tiers" || v === TIERED || v === String(TIERED)) return TIERED;
  if (v === "" || v == null) return fallback;
  return Math.min(100, Math.max(0, +v || 0));
}
// The owner's cut on one sale. The tier minimum never takes more than the net.
// The friend always gets at least this much per card (or everything after fees, if that's less): the owner's cut gives way first.
// Since Dec 12 2026. Cards already paid out keep the numbers they were paid on.
export const FRIEND_MIN = 100;
export function cutOf(sale, net, rate, soldAt) {
  let cut, pct, min = false;
  if (isTiered(rate) && newTerms(soldAt)) {           // new tiers: the owner's $1 comes first, no friend floor
    const t = TIERS.find((x) => x.under == null || sale < x.under);
    const byPct = Math.round(net * t.pct / 100);
    cut = Math.max(0, Math.min(Math.max(byPct, t.min || 0), net));
    return { cut, pct: t.pct, min: cut > byPct, floor: false };
  }
  if (!isTiered(rate)) { cut = Math.round(net * rate / 100); pct = +rate; }
  else {
    const t = TIERS_OLD.find((x) => x.under == null || sale < x.under);
    const byPct = Math.round(net * t.pct / 100);
    cut = Math.max(0, Math.min(Math.max(byPct, t.min || 0), net));
    pct = t.pct; min = cut > byPct;
  }
  const most = Math.max(0, net - FRIEND_MIN);        // the most the owner can take and still leave the friend $1
  const floor = cut > most;
  if (floor) { cut = most; min = false; }
  return { cut, pct, min, floor };
}
// A lot: several cards sold together for one price. The owner's cut is figured on the lot total (tier by the lot's price).
// On the new tiers the owner gets at least $1 for each card in the lot; before them (and on a flat %) the friend kept
// at least $1 a card. The sale, fees and cut are shared across the cards by asking price
// (evenly if none has one), so each card shows its part and the totals add up exactly.
export function lotSplit(cards, sale, fees, rate, soldAt) {
  const n = cards.length, net = sale - fees;
  const c = cutOf(sale, net, rate, soldAt);
  // New terms (owner, Jan 2 2027): a lot is always 20% of its total after fees, at least $1 for each card, whatever the lot's price.
  const lotNew = isTiered(rate) && newTerms(soldAt);
  const cut = lotNew ? Math.max(0, Math.min(net, Math.max(Math.round(net * 0.2), n * 100)))
    : Math.min(c.cut, Math.max(0, net - n * FRIEND_MIN));
  const w = cards.map((it) => Math.max(0, it.list_price || 0));
  const sumW = w.reduce((a, x) => a + x, 0);
  const weights = sumW ? w : cards.map(() => 1), total = sumW || n;
  const share = (amount) => {                         // largest-remainder rounding, so the parts sum to the whole
    const raw = weights.map((x) => amount * x / total), out = raw.map(Math.floor);
    let left = amount - out.reduce((a, x) => a + x, 0);
    raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { out[i]++; left--; } });
    return out;
  };
  const sales = share(sale), feeParts = share(fees), cuts = share(cut);
  return { net, cut, pct: lotNew ? 20 : c.pct, payout: net - cut, parts: cards.map((it, i) => ({ id: it.id, sale: sales[i], fees: feeParts[i], cut: cuts[i] })) };
}
export function split(item) {
  if (item.sale == null) return null;
  const net = item.sale - (item.fees || 0);
  if (item.payout_id && item.old_split) {            // paid out before the $1 floor existed: keep what was paid
    const old = cutOfBeforeFloor(item.sale, net, item.rate);
    return { net, ...old, payout: net - old.cut, floor: false };
  }
  if (item.lot_id && item.lot_cut != null)            // part of a lot: its share of the cut taken on the whole lot
    return { net, cut: item.lot_cut, payout: net - item.lot_cut, pct: item.lot_pct, min: false, floor: false };
  if (item.cut_fixed != null) {                     // a dollar cut agreed for this card (Dec 17 2026); never more than the net
    const cut = Math.max(0, Math.min(item.cut_fixed, net));
    return { net, cut, payout: net - cut, pct: net > 0 ? Math.round(cut / net * 1000) / 10 : 0, min: false, floor: false, fixed: true };
  }
  const { cut, pct, min, floor } = cutOf(item.sale, net, item.rate, item.sold_at ?? null);
  return { net, cut, payout: net - cut, pct, min, floor };
}
// When the $1 floor arrived. A card sold before then and already paid out keeps its old split.
const FLOOR_FROM = Date.UTC(2026, 11, 12, 6, 0);
const OLD_SPLIT_KEY = "consign/old-split-v1";
function cutOfBeforeFloor(sale, net, rate) {
  if (!isTiered(rate)) return { cut: Math.round(net * rate / 100), pct: +rate, min: false };
  const t = TIERS_OLD.find((x) => x.under == null || sale < x.under);
  const byPct = Math.round(net * t.pct / 100);
  const cut = Math.max(0, Math.min(Math.max(byPct, t.min || 0), net));
  return { cut, pct: t.pct, min: cut > byPct };
}
export const statusOf = (it) => (it.status === "sold" && it.payout_id ? "paid" : it.status);

// ---------- eBay user sign-in ----------
// What a sign-in asks eBay for. "" is the original set (sign-ins from before January 2027); "sell" adds the new listings
// call and "all" the new purchases call too. Renewing a sign-in can't ask for more than it was given, so the set is kept with it.
const API = "https://api.ebay.com/oauth/api_scope", BASE = [API, API + "/sell.fulfillment.readonly"];
const SCOPES = { "": BASE, sell: [...BASE, API + "/sell.listing.read"], all: [...BASE, API + "/sell.listing.read", API + "/buy.order.read"] };
const scopes = (mode) => (SCOPES[mode] || BASE).join(" ");
const USER_KEY = "consign/ebay-user";
const SYNC_KEY = "consign/sync";

export function ebaySetupProblem(env) {
  const m = ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "EBAY_RUNAME"].filter((k) => !env[k]);
  return m.length ? "eBay sync needs these Cloudflare settings: " + m.join(", ") : "";
}
// "state" sent to eBay and checked on the way back, so only a sign-in the owner started is accepted.
export async function makeState(env, mode = "") {
  const exp = Date.now() + 15 * 60e3 + (SCOPES[mode] && mode ? "-" + mode : "");
  return exp + "." + (await sign(env, "consign-state|" + exp));
}
export const stateMode = (s) => (/^\d+-(\w+)\./.exec(s || "") || [])[1] || "";
export async function stateOk(env, s) {
  const m = /^(\d+(?:-\w+)?)\.([\w-]+)$/.exec(s || "");
  return !!m && parseInt(m[1], 10) > Date.now() && same(m[2], await sign(env, "consign-state|" + m[1]));
}
export function authUrl(env, state) {
  return "https://auth.ebay.com/oauth2/authorize?client_id=" + encodeURIComponent(env.EBAY_CLIENT_ID) +
    "&redirect_uri=" + encodeURIComponent(env.EBAY_RUNAME) + "&response_type=code&scope=" + encodeURIComponent(scopes(stateMode(state))) +
    "&state=" + encodeURIComponent(state);
}
async function tokenCall(env, body) {
  const r = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic " + btoa(env.EBAY_CLIENT_ID + ":" + env.EBAY_CLIENT_SECRET) },
    body: new URLSearchParams(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("eBay sign-in failed (" + r.status + "): " + (j.error_description || j.error || ""));
  return j;
}
export async function finishSignIn(env, code, mode = "") {
  const j = await tokenCall(env, { grant_type: "authorization_code", code, redirect_uri: env.EBAY_RUNAME });
  await putDoc(env, USER_KEY, {
    refresh: j.refresh_token, refreshExp: Date.now() + (j.refresh_token_expires_in || 0) * 1000,
    access: j.access_token, accessExp: Date.now() + (j.expires_in || 7200) * 1000, connected: Date.now(), mode,
  });
  // A fresh sign-in clears the old "eBay stopped accepting the sign-in" error.
  const sync = (await getDoc(env, SYNC_KEY)) || {};
  if (sync.error) await putDoc(env, SYNC_KEY, { ...sync, error: "" });
  await forgetChecks(env);
  await ebayUserId(env, { fresh: true }).catch(() => {});
}
export async function disconnect(env) { await putDoc(env, USER_KEY, {}); }
export async function userToken(env) {
  const u = await getDoc(env, USER_KEY);
  if (!u || !u.refresh) return null;
  if (u.access && u.accessExp > Date.now() + 60e3) return u.access;
  const j = await tokenCall(env, { grant_type: "refresh_token", refresh_token: u.refresh, scope: scopes(u.mode) });
  u.access = j.access_token; u.accessExp = Date.now() + (j.expires_in || 7200) * 1000;
  await putDoc(env, USER_KEY, u);
  return u.access;
}
// What the saved sign-in covers: "", "sell" or "all".
export const signInMode = async (env) => ((await getDoc(env, USER_KEY)) || {}).mode || "";
// The owner's eBay user name, for the public For sale page and the sport check. It is asked for once (Trading API GetUser,
// gone on or before 2027-06-30) and kept, so nothing needs that call afterwards. A new eBay sign-in asks again.
export const SELLER_KEY = "shop/seller";
export async function ebayUserId(env, { fresh } = {}) {
  const saved = (await getDoc(env, SELLER_KEY))?.name || "";
  if (saved && !fresh) return saved;
  const token = await userToken(env);
  if (!token) return saved;
  const r = await fetch("https://api.ebay.com/ws/api.dll", {
    method: "POST",
    body: '<?xml version="1.0" encoding="utf-8"?><GetUserRequest xmlns="urn:ebay:apis:eBLBaseComponents"></GetUserRequest>',
    headers: { "content-type": "text/xml", "X-EBAY-API-SITEID": "0", "X-EBAY-API-COMPATIBILITY-LEVEL": "1349",
      "X-EBAY-API-CALL-NAME": "GetUser", "X-EBAY-API-IAF-TOKEN": token },
  });
  const name = r.ok ? unxml(tag(tag(await r.text(), "User"), "UserID")) : "";
  if (name && name !== saved) await putDoc(env, SELLER_KEY, { name, at: Date.now() });
  return name || saved;
}
// The owner's live listings read from their own eBay account, shaped like a Browse search result for /api/shop.
// Used when eBay's search won't narrow to one seller. Returns null when the account isn't connected.
export async function ownShopListings(env) {
  const token = await userToken(env);
  if (!token) return null;
  return (await activeListings(env, token)).map((l) => ({
    id: l.item_id, title: l.title, url: l.url, image: l.image, auction: l.auction, buyNow: !l.auction || l.bin > 0,
    bestOffer: l.bestOffer, bid: l.price != null ? l.price / 100 : null, currency: "USD",
    binPrice: l.auction && l.bin > 0 ? l.bin / 100 : null, bids: l.bids, endsAt: l.endsAt, listedAt: l.listedAt,
    shipping: null, shipType: "", condition: "",
  })).sort((a, b) => String(b.listedAt || "").localeCompare(String(a.listedAt || "")));
}
export async function ebayStatus(env) {
  const u = (await getDoc(env, USER_KEY)) || {};
  const s = (await getDoc(env, SYNC_KEY)) || {};
  return { mode: u.mode || "", shutoff: SHUTOFF, checks: u.refresh ? { listings: await checkStatus(env, "listings"), buys: await checkStatus(env, "buys") } : {},
    setup: ebaySetupProblem(env), connected: !!u.refresh, connectedAt: u.connected || null,
    expires: u.refreshExp || null, lastSync: s.at || null, error: s.error || "" };
}

// ---------- eBay reads ----------
const tag = (xml, t) => { const m = new RegExp("<" + t + "[^>]*>([\\s\\S]*?)</" + t + ">").exec(xml); return m ? m[1] : ""; };
export const unxml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const bigImage = (u) => (u || "").replace(/\/s-l\d+\.(jpg|jpeg|png|webp)/i, "/s-l500.$1");

// All of the owner's live listings (Trading API GetMyeBaySelling, ActiveList). Returns null if any page fails.
async function activeListings(env, token) {
  return either(env, "listings", { allowed: !!(await signInMode(env)), old: () => tradingListings(token), fresh: () => newListings(token), compare: compareListings });
}
async function tradingListings(token) {
  const first = await activePage(token, 1);          // says how many pages there are; the rest load side by side
  const rest = await Promise.all(Array.from({ length: Math.min(first.pages, 10) - 1 }, (_, i) => activePage(token, i + 2)));
  return [first, ...rest].flatMap((p) => p.list);
}
async function activePage(token, page) {
  const out = [];
  const body = `<?xml version="1.0" encoding="utf-8"?><GetMyeBaySellingRequest xmlns="urn:ebay:apis:eBLBaseComponents">
<ActiveList><Include>true</Include><Pagination><EntriesPerPage>200</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination></ActiveList>
<DetailLevel>ReturnAll</DetailLevel></GetMyeBaySellingRequest>`;
  const r = await fetch("https://api.ebay.com/ws/api.dll", {
    method: "POST", body,
    headers: { "content-type": "text/xml", "X-EBAY-API-SITEID": "0", "X-EBAY-API-COMPATIBILITY-LEVEL": "1349",
      "X-EBAY-API-CALL-NAME": "GetMyeBaySelling", "X-EBAY-API-IAF-TOKEN": token },
  });
  const xml = await r.text();
  if (!r.ok || /<Ack>Failure<\/Ack>/.test(xml)) throw new Error("eBay listings: " + (unxml(tag(xml, "LongMessage")) || "HTTP " + r.status));
  const list = tag(xml, "ActiveList");
  const pages = +tag(tag(list, "PaginationResult"), "TotalNumberOfPages") || 1;
  for (const m of list.matchAll(/<Item>([\s\S]*?)<\/Item>/g)) {
    const x = m[1];
    const price = tag(tag(x, "SellingStatus"), "CurrentPrice") || tag(x, "BuyItNowPrice") || tag(x, "StartPrice");
    out.push({
      item_id: tag(x, "ItemID"), title: unxml(tag(x, "Title")), sku: unxml(tag(x, "SKU")),
      price: cents(price), image: bigImage(unxml(tag(tag(x, "PictureDetails"), "GalleryURL"))),
      url: unxml(tag(tag(x, "ListingDetails"), "ViewItemURL")) || "https://www.ebay.com/itm/" + tag(x, "ItemID"),
      // For the public For Sale page when it reads straight from the account (see ownShopListings).
      auction: tag(x, "ListingType") === "Chinese", bids: +tag(tag(x, "SellingStatus"), "BidCount") || 0,
      bin: cents(tag(x, "BuyItNowPrice")), bestOffer: tag(tag(x, "BestOfferDetails"), "BestOfferEnabled") === "true",
      endsAt: tag(tag(x, "ListingDetails"), "EndTime") || null, listedAt: tag(tag(x, "ListingDetails"), "StartTime") || null,
    });
  }
  return { list: out, pages };
}

// Orders since a date (Fulfillment API). Fees are eBay's totalMarketplaceFee, split across line items by price,
// and so is the shipping the buyer paid (after any shipping discount).
async function orders(env, token, since, until, maxPages = 10) {
  const out = [];
  let url = "https://api.ebay.com/sell/fulfillment/v1/order?limit=200&filter=" +
    encodeURIComponent("creationdate:[" + new Date(since).toISOString() + ".." + (until ? new Date(until).toISOString() : "") + "]");
  for (let i = 0; url && i < maxPages; i++) {
    const r = await fetch(url, { headers: { authorization: "Bearer " + token } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("eBay orders: " + (j.errors?.[0]?.message || "HTTP " + r.status));
    for (const o of j.orders || []) {
      const dead = o.cancelStatus?.cancelState === "CANCELED" || o.orderPaymentStatus === "FULLY_REFUNDED";
      const lines = o.lineItems || [];
      const fee = cents(o.totalMarketplaceFee?.value) || 0;
      const ps = o.pricingSummary || {};
      const ship = Math.max(0, (cents(ps.deliveryCost?.value) || 0) - Math.abs(cents(ps.deliveryDiscount?.value) || 0));
      const sum = lines.reduce((a, l) => a + (cents(l.lineItemCost?.value) || 0), 0) || 1;
      for (const l of lines) {
        const sale = cents(l.lineItemCost?.value) || 0;
        out.push({ item_id: l.legacyItemId, sku: l.sku || "", title: l.title || "", sale,
          fees: Math.round(fee * sale / sum), ship_paid: Math.round(ship * sale / sum), sold_at: Date.parse(o.creationDate) || Date.now(), order_id: o.orderId, dead });
      }
    }
    url = j.next || null;
  }
  return { list: out, more: !!url };
}

// ---------- sport rules ----------
// Card Dealer Pro owns the eBay Custom label, so most listings carry no friend code. Instead, a listing's sport
// can decide whose it is (basketball, football and NASCAR each go to one friend).
// Order of say: the owner's own choice on /consign (moving a card) > a friend code in the Custom label > sport rule.
// Everything else is the owner's own. cs_ebay.hidden: 0 = not decided yet, 1 = the owner put it in their bucket
// by hand (rules never take it), 2 = in the owner's bucket because no rule matched (a later rule or code can still take it).
export const RULE_SPORTS = [
  { key: "basketball", label: "Basketball", aspect: /basketball/i, title: /\b(basketball|nba|wnba|ncaa ?b|march madness)\b/i, code: "RYANW" },
  { key: "football", label: "Football", aspect: /^(american )?football$/i, title: /\b(football|nfl)\b/i, code: "NICKW" },
  { key: "racing", label: "NASCAR / racing", aspect: /racing|nascar|motor/i, title: /\b(nascar|racing|daytona)\b/i, code: "CFLYNN" },
];
const RULES_KEY = "consign/sport-rules";
// { basketball: friendId|null, ... }. Until the owner saves their own, each sport goes to the friend with the matching code, if any.
export async function sportRules(env, DB) {
  const saved = await getDoc(env, RULES_KEY);
  if (saved) return saved;
  const out = {};
  for (const s of RULE_SPORTS) {
    const f = await DB.prepare("SELECT id FROM cs_friends WHERE code = ?").bind(s.code).first();
    out[s.key] = f ? f.id : null;
  }
  return out;
}
export async function saveSportRules(env, DB, body) {
  const out = {};
  for (const s of RULE_SPORTS) {
    const id = body?.[s.key] || null;
    out[s.key] = id && (await DB.prepare("SELECT 1 FROM cs_friends WHERE id = ?").bind(id).first()) ? id : null;
  }
  await putDoc(env, RULES_KEY, out);
  return out;
}
// Team names that only belong to one sport (Giants, Cardinals, Jets, Panthers, Kings, Heat, Magic, Jazz, Thunder... are left out,
// since baseball, hockey or card parallels share them). Used only when the title doesn't name the sport.
const TEAM_SPORTS = [
  ["football", /\b(chiefs|bills|dolphins|patriots|ravens|bengals|browns|steelers|texans|colts|jaguars|titans|broncos|raiders|chargers|cowboys|eagles|commanders|packers|vikings|lions|bears|buccaneers|bucs|saints|falcons|49ers|niners|seahawks|rams)\b/i],
  ["basketball", /\b(celtics|knicks|76ers|sixers|raptors|bulls|cavaliers|cavs|pistons|pacers|bucks|hornets|wizards|nuggets|timberwolves|t-?wolves|trail ?blazers|lakers|clippers|warriors|mavericks|mavs|rockets|grizzlies|pelicans|spurs|suns)\b/i],
];
export const titleSport = (title) => (RULE_SPORTS.find((s) => s.title.test(title || "")) || {}).key
  || (TEAM_SPORTS.find(([, re]) => re.test(title || "")) || [])[0] || "";
// eBay's own "Sport" item specific for the seller's live listings: { itemId: sportKey or "" }.
// "" = eBay's search knows the listing and it isn't in a rule sport. Missing = eBay's search hasn't indexed it yet.
// Uses the public Browse API (app keys), a handful of calls, only when there are listings not checked yet.
async function sportsFromEbay(env, seller) {
  const out = {};
  const page = async (params) => {
    for (let offset = 0; offset < 1000; offset += 200) {
      const j = await browse(env, { ...params, limit: "200", offset: String(offset) });
      for (const it of j.itemSummaries || []) yield_(it);
      if (!j.next) break;
    }
  };
  let yield_ = (it) => { out[it.legacyItemId || String(it.itemId).split("|")[1]] = ""; };
  const base = { category_ids: SPORTS_CARD_SINGLES, filter: "sellers:{" + seller + "}" };
  await page(base);                                   // every listing eBay's search knows
  const ref = await browse(env, { ...base, limit: "1", fieldgroups: "ASPECT_REFINEMENTS" });
  const sportAspect = (ref.refinement?.aspectDistributions || []).find((a) => a.localizedAspectName === "Sport");
  for (const v of sportAspect?.aspectValueDistributions || []) {
    const rule = RULE_SPORTS.find((s) => s.aspect.test(v.localizedAspectValue));
    if (!rule) continue;
    yield_ = (it) => { out[it.legacyItemId || String(it.itemId).split("|")[1]] = rule.key; };
    await page({ ...base, aspect_filter: "categoryId:" + SPORTS_CARD_SINGLES + ",Sport:{" + v.localizedAspectValue + "}" });
  }
  return out;
}

// ---------- sync ----------
const codeOf = (sku) => String(sku || "").trim().split(/[-_ /.#]/)[0].toUpperCase();

export async function sync(env) {
  const DB = await cdb(env);
  const status = (await getDoc(env, SYNC_KEY)) || {};
  try {
    const token = await userToken(env);
    if (!token) return { skipped: "eBay not connected" };
    const now = Date.now();
    const since = Math.min(status.ordersFrom || now - 90 * 864e5, now - 3 * 864e5);
    const [live, sold] = await Promise.all([activeListings(env, token), orders(env, token, since).then((o) => o.list)]);
    const friends = (await DB.prepare("SELECT id, code, rate FROM cs_friends").all()).results;
    const byCode = new Map(friends.map((f) => [f.code, f]));
    const items = (await DB.prepare("SELECT * FROM cs_items WHERE ebay_id IS NOT NULL OR (status = 'holding' AND platform = 'ebay')").all()).results;
    const byEbay = new Map(items.filter((i) => i.ebay_id).map((i) => [i.ebay_id, i]));
    const known = new Map((await DB.prepare("SELECT item_id FROM cs_ebay WHERE state = 'active'").all()).results.map((r) => [r.item_id, r]));
    const seen = new Map((await DB.prepare("SELECT item_id, hidden, sport, first_seen FROM cs_ebay").all()).results.map((r) => [r.item_id, r]));
    const rules = await sportRules(env, DB);
    const friendById = new Map(friends.map((f) => [f.id, f]));
    // Sport of each live listing not checked yet: eBay's Sport item specific, else words in the title.
    // A listing eBay's search hasn't picked up yet (first 30 minutes) is tried again next time unless its title already says.
    const sportOf = new Map();
    const unchecked = live.filter((l) => seen.get(l.item_id)?.sport == null);
    let fromEbay = {};
    if (unchecked.length) {
      try { const seller = await ebayUserId(env); if (seller) fromEbay = await sportsFromEbay(env, seller); } catch {}
    }
    for (const l of live) {
      const prev = seen.get(l.item_id);
      if (prev?.sport != null) { sportOf.set(l.item_id, prev.sport); continue; }
      const s = fromEbay[l.item_id] || titleSport(l.title);
      if (s || l.item_id in fromEbay || now - (prev?.first_seen || now) > 30 * 60e3) sportOf.set(l.item_id, s);
    }
    const stmts = [];

    // 1. Live listings: remember them, keep linked cards "listed", and link by custom label when it names a friend.
    const liveIds = new Set();
    for (const l of live) {
      liveIds.add(l.item_id);
      stmts.push(DB.prepare(`INSERT INTO cs_ebay (item_id, title, image, url, price, sku, state, first_seen, last_seen)
        VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?) ON CONFLICT(item_id) DO UPDATE SET title = excluded.title, image = excluded.image,
        url = excluded.url, price = excluded.price, sku = excluded.sku, state = 'active', last_seen = excluded.last_seen`)
        .bind(l.item_id, l.title, l.image, l.url, l.price, l.sku, now, now));
      if (sportOf.has(l.item_id) && seen.get(l.item_id)?.sport == null)
        stmts.push(DB.prepare("UPDATE cs_ebay SET sport = ? WHERE item_id = ?").bind(sportOf.get(l.item_id), l.item_id));
      const it = byEbay.get(l.item_id);
      if (it) {
        if (it.status !== "sold") stmts.push(DB.prepare("UPDATE cs_items SET status = 'listed', title = ?, image = ?, url = ?, list_price = ?, updated = ? WHERE id = ?")
          .bind(l.title, l.image, l.url, l.price, now, it.id));
        continue;
      }
      if (seen.get(l.item_id)?.hidden === 1) continue;     // the owner put it in their own bucket by hand
      const f = byCode.get(codeOf(l.sku)) || friendById.get(rules[sportOf.get(l.item_id)]);
      if (!f) {
        // No friend: the owner's card, once its sport is known (until then it shows as "checking").
        if (sportOf.has(l.item_id) && !seen.get(l.item_id)?.hidden) stmts.push(DB.prepare("UPDATE cs_ebay SET hidden = 2 WHERE item_id = ?").bind(l.item_id));
        continue;
      }
      // A relisted card: same friend, same title, waiting "with the owner" after its last listing ended.
      const again = items.find((i) => i.friend_id === f.id && i.status === "holding" && i.title === l.title);
      if (again) {
        stmts.push(DB.prepare("UPDATE cs_items SET ebay_id = ?, status = 'listed', image = ?, url = ?, list_price = ?, note = NULL, updated = ? WHERE id = ?")
          .bind(l.item_id, l.image, l.url, l.price, now, again.id));
        again.status = "listed"; again.ebay_id = l.item_id;
      } else {
        stmts.push(DB.prepare(`INSERT INTO cs_items (id, friend_id, title, image, url, platform, ebay_id, status, list_price, rate, added, updated)
          VALUES (?, ?, ?, ?, ?, 'ebay', ?, 'listed', ?, ?, ?, ?)`).bind(newId(), f.id, l.title, l.image, l.url, l.item_id, l.price, f.rate, now, now));
      }
      byEbay.set(l.item_id, { ebay_id: l.item_id });
    }

    // 2. Sales: fill in sale price and eBay's fee. A cancelled or refunded order puts the card back "with the owner".
    const soldIds = new Set(), undone = [];
    for (const s of sold) {
      if (!s.item_id) continue;
      const it = byEbay.get(s.item_id);
      if (s.dead) {
        if (it && it.id && it.order_id === s.order_id && !it.payout_id) stmts.push(DB.prepare(
          "UPDATE cs_items SET status = 'holding', sale = NULL, fees = NULL, sold_at = NULL, order_id = NULL, note = 'Sale was cancelled', updated = ? WHERE id = ?").bind(now, it.id));
        // The owner's own card comes back to /collection, and the order no longer counts as a sale.
        stmts.push(DB.prepare("UPDATE cs_ebay SET state = CASE state WHEN 'sold' THEN 'ended' ELSE state END, sale = NULL, fees = NULL, order_id = NULL WHERE item_id = ? AND order_id = ?").bind(s.item_id, s.order_id));
        undone.push("ebay:" + s.item_id + ":" + s.order_id);
        continue;
      }
      soldIds.add(s.item_id);
      stmts.push(DB.prepare(`INSERT INTO cs_ebay (item_id, title, sku, state, sale, fees, ship_paid, sold_at, order_id, first_seen, last_seen)
        VALUES (?, ?, ?, 'sold', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET state = 'sold', sale = excluded.sale, fees = excluded.fees,
        ship_paid = excluded.ship_paid, sold_at = excluded.sold_at, order_id = excluded.order_id, last_seen = excluded.last_seen`)
        .bind(s.item_id, s.title, s.sku, s.sale, s.fees, s.ship_paid, s.sold_at, s.order_id, now, now));
      if (it && it.id) {
        // Don't overwrite numbers the owner has corrected by hand on an order we've already recorded.
        if (it.order_id !== s.order_id) stmts.push(DB.prepare(
          "UPDATE cs_items SET status = 'sold', sale = ?, fees = ?, ship_paid = ?, sold_at = ?, order_id = ?, updated = ? WHERE id = ?")
          .bind(s.sale, s.fees, s.ship_paid, s.sold_at, s.order_id, now, it.id));
        // Sales recorded before shipping was tracked pick it up once.
        else if (it.ship_paid == null) stmts.push(DB.prepare("UPDATE cs_items SET ship_paid = ? WHERE id = ? AND ship_paid IS NULL").bind(s.ship_paid, it.id));
      } else if (!it) {
        const prev = seen.get(s.item_id);
        const f = prev?.hidden === 1 ? null : byCode.get(codeOf(s.sku)) || friendById.get(rules[prev?.sport ?? titleSport(s.title)]);
        if (f) {
          stmts.push(DB.prepare(`INSERT INTO cs_items (id, friend_id, title, platform, ebay_id, status, sale, fees, ship_paid, rate, sold_at, order_id, url, added, updated)
            VALUES (?, ?, ?, 'ebay', ?, 'sold', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(newId(), f.id, s.title, s.item_id, s.sale, s.fees, s.ship_paid, f.rate, s.sold_at,
            s.order_id, "https://www.ebay.com/itm/" + s.item_id, now, now));
          byEbay.set(s.item_id, { ebay_id: s.item_id });
        }
      }
    }

    // 3. Listings that disappeared without a sale ended unsold: the card is back "with the owner".
    for (const it of items) {
      if (it.status === "listed" && it.ebay_id && !liveIds.has(it.ebay_id) && !soldIds.has(it.ebay_id)) {
        stmts.push(DB.prepare("UPDATE cs_items SET status = 'holding', note = 'Listing ended without a sale', updated = ? WHERE id = ?").bind(now, it.id));
      }
    }
    for (const id of known.keys()) if (!liveIds.has(id) && !soldIds.has(id))
      stmts.push(DB.prepare("UPDATE cs_ebay SET state = 'ended' WHERE item_id = ? AND state = 'active'").bind(id));

    for (let i = 0; i < stmts.length; i += 80) await DB.batch(stmts.slice(i, i + 80));
    if (undone.length) await unsell(env, undone);
    await putDoc(env, SYNC_KEY, { at: now, error: "", ordersFrom: now, listings: live.length, orders: sold.length });
    return { ok: true, listings: live.length, orders: sold.length };
  } catch (e) {
    await putDoc(env, SYNC_KEY, { ...status, error: e.message, tried: Date.now() });
    return { error: e.message };
  }
}

export async function syncIfStale(env, minutes) {
  const s = (await getDoc(env, SYNC_KEY)) || {};
  if (Date.now() - Math.max(s.at || 0, s.tried || 0) < minutes * 60e3) return null;
  return sync(env);
}

// ---------- a whole year of eBay sales ----------
// The regular sync only looks back a few days. This pulls every eBay sale of the year, works out each card's sport
// (eBay's Sport item specific via Browse or GetItem, else the title), and gives it to a friend by the same rules as new listings:
// a friend code in the Custom label, else the sport rule. Everything else stays the owner's. A card the owner already moved by
// hand, or that's already on a friend's list, is left alone. Run it again any time: it only adds what's missing.
// Each call does a slice of the work (Cloudflare caps outside calls per request), so the owner page calls it until done.
const IMPORT_KEY = (y) => "consign/import-" + y;
export const TIERS_FROM = Date.UTC(2026, 11, 11, 6, 0);    // before the tiers, the owner took a flat 20%
export const TRACKER_FROM = Date.UTC(2026, 11, 10, 6, 0);  // sales before the tracker existed were paid outside it
const yearRange = (y) => [Date.UTC(y, 0, 1, 6), Date.UTC(y + 1, 0, 1, 6)];   // Jan 1 to Jan 1, Central time
const ruleSport = (v) => (RULE_SPORTS.find((s) => s.aspect.test(v)) || {}).key || "";
async function itemDetails(env, token, itemId) {
  const b = await browseListing(env, itemId);
  if (b) return { sport: b.sport ? ruleSport(b.sport) : null, image: bigImage(b.pics[0]) };
  const body = `<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">
<ItemID>${String(itemId).replace(/\D/g, "")}</ItemID><IncludeItemSpecifics>true</IncludeItemSpecifics></GetItemRequest>`;
  const r = await fetch("https://api.ebay.com/ws/api.dll", {
    method: "POST", body,
    headers: { "content-type": "text/xml", "X-EBAY-API-SITEID": "0", "X-EBAY-API-COMPATIBILITY-LEVEL": "1349",
      "X-EBAY-API-CALL-NAME": "GetItem", "X-EBAY-API-IAF-TOKEN": token },
  });
  const xml = await r.text();
  if (!r.ok || /<Ack>Failure<\/Ack>/.test(xml)) return null;          // eBay drops ended listings after a while
  let sport = null;
  for (const m of tag(xml, "ItemSpecifics").matchAll(/<NameValueList>([\s\S]*?)<\/NameValueList>/g)) {
    if (unxml(tag(m[1], "Name")).toLowerCase() !== "sport") continue;
    sport = ruleSport(unxml(tag(m[1], "Value")));
  }
  return { sport, image: bigImage(unxml(tag(tag(xml, "PictureDetails"), "GalleryURL")) || unxml(tag(tag(xml, "PictureDetails"), "PictureURL"))) };
}

export async function importYear(env, year, { restart } = {}) {
  const DB = await cdb(env);
  const token = await userToken(env);
  if (!token) throw new Error("Connect eBay first");
  const [from, to] = yearRange(year);
  const st = (!restart && (await getDoc(env, IMPORT_KEY(year)))) || {};
  const now = Date.now();
  let calls = 0;
  // 1. The year's orders, once per run (up to 40 pages of 200).
  if (!st.ordersAt) {
    const o = await orders(env, token, from, Math.min(to, now), 40);
    calls += Math.ceil(o.list.length / 200) || 1;
    const stmts = [];
    for (const s of o.list) {
      if (!s.item_id || s.dead) continue;
      stmts.push(DB.prepare(`INSERT INTO cs_ebay (item_id, title, sku, url, state, sale, fees, ship_paid, sold_at, order_id, first_seen, last_seen)
        VALUES (?, ?, ?, ?, 'sold', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET state = 'sold', sale = excluded.sale, fees = excluded.fees, ship_paid = excluded.ship_paid,
        sold_at = excluded.sold_at, order_id = excluded.order_id, title = COALESCE(cs_ebay.title, excluded.title), sku = COALESCE(NULLIF(cs_ebay.sku, ''), excluded.sku)`)
        .bind(s.item_id, s.title, s.sku, "https://www.ebay.com/itm/" + s.item_id, s.sale, s.fees, s.ship_paid, s.sold_at, s.order_id, now, now));
    }
    for (let i = 0; i < stmts.length; i += 80) await DB.batch(stmts.slice(i, i + 80));
    Object.assign(st, { ordersAt: now, orders: o.list.filter((s) => !s.dead).length, more: o.more });
  }
  const friends = (await DB.prepare("SELECT id, name, code, rate FROM cs_friends").all()).results;
  const byCode = new Map(friends.map((f) => [f.code, f])), byId = new Map(friends.map((f) => [f.id, f]));
  const rules = await sportRules(env, DB);
  const open = (await DB.prepare(`SELECT e.* FROM cs_ebay e LEFT JOIN cs_items i ON i.ebay_id = e.item_id
    WHERE i.id IS NULL AND e.state = 'sold' AND e.sold_at >= ? AND e.sold_at < ? AND COALESCE(e.hidden, 0) != 1 ORDER BY e.sold_at`)
    .bind(from, to).all()).results;
  // 2. Sport for sales not checked yet: eBay's item specifics first (a few per call), else the title.
  const need = open.filter((e) => e.sport == null && !byCode.has(codeOf(e.sku)));
  const batch = need.slice(0, Math.max(0, 20 - calls));   // up to two lookups each
  if (batch.length) await warmUp(env);
  const found = new Map();
  for (let i = 0; i < batch.length; i += 6) {
    const got = await Promise.all(batch.slice(i, i + 6).map((e) => itemDetails(env, token, e.item_id).catch(() => null)));
    batch.slice(i, i + 6).forEach((e, k) => found.set(e.item_id, got[k]));
  }
  const stmts = [];
  for (const e of batch) {
    const d = found.get(e.item_id);
    e.sport = d?.sport || titleSport(e.title);
    if (d?.image && !e.image) e.image = d.image;
    stmts.push(DB.prepare("UPDATE cs_ebay SET sport = ?, image = COALESCE(image, ?) WHERE item_id = ?").bind(e.sport, d?.image || null, e.item_id));
  }
  // 3. Give each sorted sale to its friend; the rest are the owner's.
  for (const e of open) {
    const coded = byCode.get(codeOf(e.sku));
    if (!coded && e.sport == null) continue;                 // not checked yet: next call
    const f = coded || byId.get(rules[e.sport]);
    if (!f) {
      if (!e.hidden) stmts.push(DB.prepare("UPDATE cs_ebay SET hidden = 2 WHERE item_id = ?").bind(e.item_id));
      continue;
    }
    const rate = e.sold_at < TIERS_FROM && isTiered(f.rate) ? 20 : f.rate;
    stmts.push(DB.prepare(`INSERT INTO cs_items (id, friend_id, title, image, url, platform, ebay_id, status, sale, fees, ship_paid, rate, sold_at, order_id, imported, added, updated)
      VALUES (?, ?, ?, ?, ?, 'ebay', ?, 'sold', ?, ?, ?, ?, ?, ?, 1, ?, ?)`).bind(newId(), f.id, e.title || "eBay item " + e.item_id, e.image || null,
      e.url || "https://www.ebay.com/itm/" + e.item_id, e.item_id, e.sale, e.fees || 0, e.ship_paid ?? null, rate, e.sold_at, e.order_id, now, now));
  }
  for (let i = 0; i < stmts.length; i += 80) await DB.batch(stmts.slice(i, i + 80));
  const remaining = need.length - batch.length;
  if (!remaining) st.doneAt = now;
  await putDoc(env, IMPORT_KEY(year), st);
  const added = (await DB.prepare(`SELECT f.name, COUNT(*) AS n FROM cs_items i JOIN cs_friends f ON f.id = i.friend_id
    WHERE i.platform = 'ebay' AND i.sold_at >= ? AND i.sold_at < ? GROUP BY f.name ORDER BY f.name`).bind(from, to).all()).results;
  const mine = (await DB.prepare(`SELECT COUNT(*) AS n FROM cs_ebay e LEFT JOIN cs_items i ON i.ebay_id = e.item_id
    WHERE i.id IS NULL AND e.state = 'sold' AND e.sold_at >= ? AND e.sold_at < ?`).bind(from, to).first()).n;
  return { year, orders: st.orders, more: !!st.more, remaining, checked: batch.length,
    friends: Object.fromEntries(added.map((r) => [r.name, r.n])), mine, done: !remaining };
}
export async function importStatus(env, year) { return (await getDoc(env, IMPORT_KEY(year))) || null; }

// ---------- views ----------
export function itemOut(it, forFriend) {
  const sp = split(it) || {};
  const o = {
    id: it.id, title: it.title, image: it.image || "", url: it.url || "", platform: it.platform, status: statusOf(it),
    listPrice: it.list_price, sale: it.sale, fees: it.fees, rate: isTiered(it.rate) ? TIERED : it.rate, net: sp.net ?? null, cut: sp.cut ?? null,
    payout: sp.payout ?? null, pct: sp.pct ?? null, min: !!sp.min, floor: !!sp.floor, fixed: !!sp.fixed, cutFixed: it.cut_fixed ?? null, soldAt: it.sold_at, note: it.note || "", added: it.added, payoutId: it.payout_id || null, imported: !!it.imported,
    lot: it.lot_id ? { size: it.lot_size, sale: it.lot_sale, pct: it.lot_pct } : null,
  };
  if (!forFriend) { o.friendId = it.friend_id; o.ebayId = it.ebay_id; o.shipPaid = it.ship_paid ?? null; o.shipLabel = it.ship_label ?? null; }
  return o;
}
export function totals(items, payouts) {
  const t = { asking: 0, cards: items.length, holding: 0, listed: 0, sold: 0, salesTotal: 0, earned: 0, paid: 0, owed: 0 };
  for (const it of items) {
    const st = statusOf(it);
    if (st === "listed" && it.list_price) t.asking += it.list_price;
    if (st === "holding") t.holding++; else if (st === "listed") t.listed++; else if (st === "sold" || st === "paid") t.sold++;
    const sp = split(it);
    if (sp && it.status === "sold") { t.salesTotal += it.sale; t.earned += sp.payout; }
  }
  t.paid = payouts.reduce((a, p) => a + p.amount, 0);
  t.owed = t.earned - t.paid;
  return t;
}
// ---------- consignment agreement ----------
// Change AGREEMENT_VERSION whenever the wording changes: friends are then asked to accept again.
export const AGREEMENT_VERSION = "2027-01-02b";
const usd = (c) => "$" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
function cutWords(rate) {
  if (!isTiered(rate)) return `${+rate}% of what's left`;
  let lo = 0;
  const parts = TIERS.map((t) => {
    const range = t.under == null ? usd(lo) + " and up" : lo ? usd(lo) + " to " + usd(t.under - 1) : "under " + usd(t.under);
    lo = t.under;
    return `${range}: ${t.pct}%${t.min ? " or " + usd(t.min) + ", whichever is more" : ""}`;
  });
  return "a share of what's left, set by the sale price: " + parts.join("; ");
}
export function agreementTerms(friendName, rate) {
  return [
    `This is between ${friendName} ("you") and Gavel & Glove ("me") for the cards you leave with me to sell.`,
    "Your cards stay yours until they sell. I'm holding them and selling them for you.",
    "I list your cards on eBay and CollX, and sometimes sell them in person. I set prices at current market value, and I'll check with you first on any card you ask me to.",
    isTiered(rate)
      ? `When a card sells, the platform's fees come off first. I keep ${cutWords(rate)}. You get the rest. If a card brings in less than $1 after fees, I keep what's left. Cards sold together as one lot: I keep 20% of the lot's total after fees, and at least $1 for each card in it.`
      : `When a card sells, the platform's fees come off first. I keep ${cutWords(rate)}. You get the rest, and always at least $1 a card (or everything after fees, if a card brings in less than that).`,
    "The buyer pays shipping. Any difference between what they pay and what the label costs covers my cost of shipping supplies, and doesn't change your share.",
    "I send your share by Venmo, usually within 7 days after the buyer's payment clears. Every sale and payment shows on your page.",
    "If a sale is cancelled or the buyer returns the card, the card comes back to your list, and any share already paid for it comes off your next payment.",
    "I store and ship your cards carefully and handle buyers, shipping and returns.",
    "You can ask for any unsold card back at any time. A card in a live auction or with an accepted offer finishes first.",
    "Your share is your income, and you handle any taxes on it.",
    "Either of us can end this at any time. Unsold cards then come back to you.",
  ];
}
async function agreementOf(DB, friendId) {
  return DB.prepare("SELECT version, name, accepted_at, terms FROM cs_agreements WHERE friend_id = ? ORDER BY accepted_at DESC LIMIT 1").bind(friendId).first();
}
// The typed name has to share a word with the friend's name ("Sam" and "Samuel Jones" both pass for Sam Jones).
export function nameFits(typed, name) {
  const ws = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
  const a = ws(typed), b = ws(name);
  return !b.length || a.some((x) => b.some((y) => x === y || (x.length > 2 && y.length > 2 && x.slice(0, 3) === y.slice(0, 3))));
}
export async function acceptAgreement(env, id, typedName) {
  const DB = await cdb(env);
  const f = await DB.prepare("SELECT * FROM cs_friends WHERE id = ?").bind(id).first();
  if (!f) return null;
  const name = String(typedName || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (name.length < 2) throw new Error("Type your full name to accept");
  if (!nameFits(name, f.name)) throw new Error("Type your own full name. This page is for " + f.name + ".");
  await DB.prepare("INSERT INTO cs_agreements (id, friend_id, version, terms, name, accepted_at, via) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(newId(), f.id, AGREEMENT_VERSION, agreementTerms(f.name, f.rate).join("\n"), name, Date.now(), "signin").run();
  return true;
}

// A friend's own page, found by their private link ({ link }) or their sign-in ({ id }).
export async function friendView(env, { link, id }) {
  const DB = await cdb(env);
  const f = link ? await DB.prepare("SELECT * FROM cs_friends WHERE link = ?").bind(link).first()
    : await DB.prepare("SELECT * FROM cs_friends WHERE id = ?").bind(id).first();
  if (!f) return null;
  const items = (await DB.prepare("SELECT * FROM cs_items WHERE friend_id = ? ORDER BY COALESCE(sold_at, added) DESC").bind(f.id).all()).results;
  const payouts = (await DB.prepare("SELECT * FROM cs_payouts WHERE friend_id = ? ORDER BY paid_at DESC").bind(f.id).all()).results;
  const s = (await getDoc(env, SYNC_KEY)) || {};
  const a = await agreementOf(DB, f.id);
  return {
    agreement: {
      version: AGREEMENT_VERSION, terms: agreementTerms(f.name, f.rate),
      accepted: a ? { at: a.accepted_at, name: a.name, current: a.version === AGREEMENT_VERSION } : null,
    },
    name: f.name, rate: isTiered(f.rate) ? TIERED : f.rate, tiers: TIERS, updated: s.at || null,
    items: items.map((i) => itemOut(i, true)),
    payouts: payouts.map((p) => ({ amount: p.amount, paidAt: p.paid_at, method: p.method || "", note: p.note || "" })),
    totals: totals(items, payouts),
  };
}
