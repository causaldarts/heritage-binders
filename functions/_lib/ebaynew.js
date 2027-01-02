// eBay's current GraphQL API, which takes over from the Trading API (switched off on or before 2027-06-30).
//   live listings: sellerListingSearch, needs the sell.listing.read permission   (was GetMyeBaySelling)
//   purchases:     orders.buyerOrders,  needs the buy.order.read permission      (was GetOrders as the buyer)
// Until the shutoff the old calls stay in charge, because friends' money is worked out from them. Once the owner has signed
// in with the new permissions, the new calls are read beside them and compared (at most once a day when they agree).
// They step in when the old ones stop answering, provided they have agreed before, and for good from SHUTOFF.
// Schema: developer.ebay.com/develop/api/spec/listing.graphqls. eBay takes input through variables only.
import { getDoc, putDoc } from "./auth.js";

export const SHUTOFF = Date.UTC(2027, 5, 30);
const URL_ = "https://graphqlapi.ebay.com/graphql";
const cents = (v) => (v === "" || v == null || !isFinite(+v) ? null : Math.round(+v * 100));
const bigImage = (u) => (u || "").replace(/\/s-l\d+\.(jpg|jpeg|png|webp)/i, "/s-l500.$1");

async function ask(token, query, variables, what) {
  const r = await fetch(URL_, { method: "POST", body: JSON.stringify({ query, variables }),
    headers: { authorization: "Bearer " + token, "content-type": "application/json", "X-EBAY-C-MARKETPLACE-ID": "EBAY_US" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.data) throw new Error(what + ": " + (j.errors?.[0]?.message || "HTTP " + r.status));
  return { data: j.data, problem: j.errors?.[0]?.message || "" };
}

// ---------- live listings ----------
export const LISTINGS = `query Live($input: SellerActiveListingSearchInput) {
  sellerListingSearch { activeListings(searchInput: $input) {
    __typename
    ... on SellerListingSearchInvalidInput { errorMessage }
    ... on SellerListings {
      pagination { nextCursor totalElements }
      listings { listingId listing {
        __typename
        ... on VariationListing { sku }
        sellerProduct { title images { ebayImageUrl order } }
        listingTerms { listingFormat bestOfferTerms { acceptBestOffer } lifecycleTerms { startAt scheduledEndAt } }
        items { sku
          itemTerms { pricingTerms { fixedPrice { original { value } } auctionPrice { startingBidPrice { original { value } } } } }
          auctionDataSummary { endAtOrAfter bidStatistics { userSubmittedBidCount } leadingBid { bidAmount { original { value } } } } }
      } }
    }
  } }
}`;
// One listing, in the shape activeListings (consign.js) gives.
export function readListing(ref) {
  const l = ref.listing || {}, p = l.sellerProduct || {}, t = l.listingTerms || {}, it = l.items?.[0] || {}, a = it.auctionDataSummary || {};
  const price = it.itemTerms?.pricingTerms || {}, fixed = cents(price.fixedPrice?.original?.value), auction = t.listingFormat === "AUCTION";
  const pics = [...(p.images || [])].sort((x, y) => (x.order ?? 0) - (y.order ?? 0));
  return {
    item_id: String(ref.listingId), title: p.title || "", sku: l.sku || it.sku || "",
    price: auction ? cents(a.leadingBid?.bidAmount?.original?.value) ?? cents(price.auctionPrice?.startingBidPrice?.original?.value) : fixed,
    image: bigImage(pics[0]?.ebayImageUrl), url: "https://www.ebay.com/itm/" + ref.listingId,
    auction, bids: a.bidStatistics?.userSubmittedBidCount || 0, bin: auction ? fixed : null,
    bestOffer: !!t.bestOfferTerms?.acceptBestOffer, endsAt: t.lifecycleTerms?.scheduledEndAt || a.endAtOrAfter || null, listedAt: t.lifecycleTerms?.startAt || null,
  };
}
// Every live listing, or an error: a short list would make cards look ended.
export async function newListings(token) {
  const out = new Map(); let input = { pagination: { maxPageSize: 100 } }, total = null;
  for (let page = 1; page <= 30; page++) {
    const { data, problem } = await ask(token, LISTINGS, { input }, "eBay listings"), r = data.sellerListingSearch?.activeListings;
    if (!r || r.__typename === "SellerListingSearchInvalidInput") throw new Error("eBay listings: " + (r?.errorMessage || problem || "no answer"));
    total = r.pagination?.totalElements ?? total;
    for (const ref of r.listings || []) {
      const l = readListing(ref);
      if (!l.title || l.price == null) throw new Error("eBay listings: " + (problem || "listing " + l.item_id + " came back incomplete"));
      out.set(l.item_id, l);
    }
    const next = r.pagination?.nextCursor;
    if (!next) {
      if (total != null && out.size < total) throw new Error(`eBay listings: only ${out.size} of ${total} came back`);
      return [...out.values()];
    }
    input = { pagination: { pageCursor: next, pageIndex: /^\d+$/.test(next) ? +next : page } };
  }
  throw new Error("eBay listings: too many pages");
}
export function compareListings(old, now) {
  const by = new Map(now.map((l) => [l.item_id, l])), ids = new Set(old.map((l) => l.item_id));
  const missing = old.filter((l) => !by.has(l.item_id)).length, extra = now.filter((l) => !ids.has(l.item_id)).length;
  const off = (k) => old.filter((l) => by.has(l.item_id) && (by.get(l.item_id)[k] ?? "") !== (l[k] ?? "")).length;
  const bad = [[missing, "missing"], [extra, "extra"], [off("price"), "with another price"], [off("title"), "with another title"], [off("sku"), "with another custom label"]].filter(([n]) => n);
  return { ok: !bad.length, n: old.length, note: bad.map(([n, w]) => n + " " + w).join(", ") };
}

// ---------- purchases ----------
export const ORDERS = `query Bought($input: OrdersInput!) {
  orders { buyerOrders(input: $input) {
    pagination { nextCursor }
    orders { orderId placedAt confirmedAt
      orderState { __typename ... on OrderConfirmed { cancelState { __typename } refundState { __typename } } }
      totals { orderTotal { original { value } } subtotal { original { value } } shippingTotal { original { value } } packageHandlingTotal { original { value } } taxTotal { original { value } } }
      orderLineItems { orderLineItemId
        lineItemTotals { subtotal { original { value } } }
        lineItem { __typename ... on ContractListingItem { quantity item { itemId itemIdRestReference } } } }
    }
  } }
}`;
// Orders -> purchases like readOrders (buys.js) makes, but eBay leaves out the title here: the caller fills it in.
// share splits an amount over weights to the cent.
export function readBought(orders, share) {
  const out = [], m = (x) => cents(x?.original?.value) || 0;
  for (const o of orders) {
    const s = o.orderState || {}, t = o.totals || {}, lines = o.orderLineItems || [];
    const cancelled = s.__typename === "OrderCancelled" || s.cancelState?.__typename === "ContractCancelCompleted";
    if (s.__typename !== "OrderConfirmed" && !cancelled) continue;
    const plain = m(t.subtotal) + m(t.shippingTotal) + m(t.packageHandlingTotal), total = m(t.orderTotal) || plain;
    const all = Math.abs(total - plain) <= 1 ? total + m(t.taxTotal) : total;       // a total that leaves the sales tax out
    const parts = share(all, lines.map((l) => m(l.lineItemTotals?.subtotal)));
    lines.forEach((l, i) => {
      const it = l.lineItem || {}, item = (/^v1\|(\d+)\|/.exec(it.item?.itemIdRestReference || "") || [])[1];
      if (it.__typename !== "ContractListingItem" || !item) return;
      out.push({ key: "ebay:" + l.orderLineItemId, platform: "ebay", item, title: "", qty: Math.max(1, it.quantity || 1), cost: parts[i],
        at: Date.parse(o.placedAt) || Date.parse(o.confirmedAt) || Date.now(), dead: cancelled || s.refundState?.__typename === "ContractFullyRefunded" ? 1 : 0 });
    });
  }
  return out;
}
export async function newBought(token, from, to, share) {
  const all = [], iso = (t) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
  let input = { ordersFirstPage: { maxPageSize: 100, filter: { dateRange: { dateType: "CONFIRMED", dateTimeRange: { startDateTime: iso(from), endDateTime: iso(to) } },
    filter: { includeAbandoned: false, includeCancelled: true, includeConfirmed: true, includePlaced: false }, sort: { sortField: "CONFIRMED_AT", sortOrder: "DESC" } } } };
  for (let page = 1; page <= 10; page++) {
    const { data, problem } = await ask(token, ORDERS, { input }, "eBay purchases"), r = data.orders?.buyerOrders;
    if (!r) throw new Error("eBay purchases: " + (problem || "no answer"));
    all.push(...readBought(r.orders || [], share));
    if (!r.pagination?.nextCursor) break;
    input = { ordersPage: { maxPageSize: 100, pageCursor: r.pagination.nextCursor } };
  }
  return all;
}
// The new API numbers order lines its own way, so a purchase already on file (same listing, bought within 30 days)
// keeps the key it has and isn't added twice. Returns [new row, known row or undefined] pairs.
export function pairUp(rows, known) {
  const keys = new Map(known.map((k) => [k.key, k])), mate = new Map(), used = new Set();
  for (const r of rows) if (keys.has(r.key)) { mate.set(r, keys.get(r.key)); used.add(r.key); }
  const near = rows.filter((r) => !mate.has(r)).flatMap((r) => known.filter((k) => String(k.item) === r.item && !used.has(k.key)).map((k) => ({ r, k, d: Math.abs(k.at - r.at) })))
    .filter((x) => x.d < 30 * 864e5).sort((a, b) => a.d - b.d);
  for (const { r, k } of near) if (!mate.has(r) && !used.has(k.key)) { mate.set(r, k); used.add(k.key); }
  return rows.map((r) => [r, mate.get(r)]);
}
export function compareBought(old, now, from) {
  const pairs = pairUp(now, old), got = new Map(pairs.filter(([, k]) => k).map(([r, k]) => [k.key, r])), live = old.filter((k) => !k.dead);
  const missing = live.filter((k) => !got.has(k.key)).length;
  const cost = live.filter((k) => got.has(k.key) && Math.abs(got.get(k.key).cost - k.cost) > 2).length;
  const state = old.filter((k) => got.has(k.key) && got.get(k.key).dead !== k.dead).length;
  // An order placed before the window and paid inside it is in the new list only.
  const extra = pairs.filter(([r, k]) => !k && !r.dead && r.at > from + 7 * 864e5).length;
  const bad = [[missing, "missing"], [extra, "extra"], [cost, "with another cost"], [state, "with another refund status"]].filter(([n]) => n);
  return { ok: !bad.length, n: old.length, note: bad.map(([n, w]) => n + " " + w).join(", ") };
}

// ---------- which one answers ----------
const KEY = (kind) => "ebay/new-" + kind;
export const checkStatus = async (env, kind) => (await getDoc(env, KEY(kind))) || null;
export const forgetChecks = async (env) => { for (const k of ["listings", "buys"]) if (await getDoc(env, KEY(k))) await putDoc(env, KEY(k), {}); };
// allowed: the sign-in covers the new call. old() and fresh() read eBay; compare(old, new) -> { ok, n, note }.
export async function either(env, kind, { allowed, old, fresh, compare }) {
  const now = Date.now();
  if (now >= SHUTOFF) {
    if (!allowed) return old().catch(() => { throw new Error("eBay switched off the old connection. Update the eBay sign-in on Consignments."); });
    try { return await fresh(); } catch (e) { return old().catch(() => { throw e; }); }
  }
  if (!allowed) return old();
  const s = (await getDoc(env, KEY(kind))) || {};
  let was;
  try { was = await old(); }
  catch (e) {
    if (!s.proven) throw e;
    return fresh().catch(() => { throw e; });
  }
  if (now - (s.at || 0) > (s.ok ? 24 : 1) * 36e5) {
    let c; try { c = compare(was, await fresh()); } catch (e) { c = { ok: false, n: was.length, note: e.message }; }
    await putDoc(env, KEY(kind), { at: now, ...c, proven: c.ok || !!s.proven }).catch(() => {});
  }
  return was;
}
