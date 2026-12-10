// CardHedger: sold prices matched to the exact card, parallel and grade (eBay, Fanatics, Goldin, Heritage...).
// Needs the CARDHEDGER_API_KEY secret. Answers are cached for 12 hours in D1 to save the plan's quota.
import { getDoc, putDoc } from "./auth.js";

const BASE = "https://api.cardhedger.com";
const TTL = 12 * 3600e3;

async function chPost(env, path, body) {
  const key = "ch/" + path + "/" + JSON.stringify(body);
  const hit = await getDoc(env, key);
  if (hit && hit.at > Date.now() - TTL) return hit.v;
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "X-API-Key": env.CARDHEDGER_API_KEY, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (r.status === 404) { await putDoc(env, key, { at: Date.now(), v: null }); return null; }
  if (!r.ok) {
    let msg = ""; try { const j = await r.json(); msg = j.detail || j.message || j.error || ""; if (typeof msg !== "string") msg = JSON.stringify(msg); } catch {}
    throw new Error("CardHedger " + r.status + (msg ? ": " + msg : ""));
  }
  const v = await r.json();
  await putDoc(env, key, { at: Date.now(), v });
  return v;
}

const priceAt = (card, grade) => {
  const p = (card?.prices || []).find((x) => String(x.grade).toLowerCase() === String(grade).toLowerCase());
  return p && p.price != null && isFinite(+p.price) ? +p.price : null;
};
const slim = (c, grade) => ({
  card_id: c.card_id,
  description: c.description,
  variant: c.variant || c.subset || "Base",
  number: c.number,
  image: c.image || "",
  price: priceAt(c, grade),
  rawPrice: priceAt(c, "Raw"),
  sales7: c["7 Day Sales"] ?? null,
  sales30: c["30 Day Sales"] ?? null,
});

// Recent sales of one card at one grade.
export async function chSales(env, cardId, grade, count = 20) {
  const c = await chPost(env, "/v1/cards/comps", { card_id: cardId, grade: grade || "Raw", count, include_raw_prices: true });
  if (!c) return { comp: null, sales: [] };
  return {
    comp: c.comp_price ?? null, high: c.high ?? null, low: c.low ?? null,
    sales: (c.raw_prices || []).map((s) => ({
      price: s.price != null ? +s.price : null, date: s.sale_date || "", type: s.sale_type || "",
      source: s.price_source || "", grade: s.grade || "", title: s.title || "", url: s.sale_url || "", image: s.image || "",
    })).sort((a, b) => String(b.date).localeCompare(String(a.date))),
  };
}

// From an eBay listing title: the matching card, every parallel of it with market prices,
// and the recent sales of the matched parallel.
export async function chForListing(env, title, grade) {
  const m = await chPost(env, "/v1/cards/card-match", { query: title, category: "Baseball", max_candidates: 10 });
  const match = m?.match;
  if (!match?.card_id) return { matched: false };
  const g = grade || "Raw";
  const v = await chPost(env, "/v1/cards/card-variants", { card_id: match.card_id });
  const variants = [match, ...((v?.cards) || []).filter((c) => c.card_id !== match.card_id)].map((c) => slim(c, g));
  variants.sort((a, b) => (a.price ?? a.rawPrice ?? 1e12) - (b.price ?? b.rawPrice ?? 1e12));
  let sales = { comp: null, sales: [] };
  try { sales = await chSales(env, match.card_id, g); } catch (e) { sales.error = e.message; }
  return {
    matched: true, grade: g,
    confidence: match.confidence ?? null,
    card: { card_id: match.card_id, description: match.description, player: match.player, set: match.set, number: match.number, variant: match.variant || "Base" },
    variants, ...sales,
  };
}
