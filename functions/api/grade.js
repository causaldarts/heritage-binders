// "Grade or skip" card search, for the /grade calculator. Signed-in only (owner, friends, guests),
// because both eBay and PSA limit how many calls the site may make a day.
//
// GET /api/grade?q=<card name> ->
//   { name, query, listings: [examples], prices: { raw, psa10, psa9, psa8 } (median live eBay asks, with counts),
//     cert: { number, source } | null, psa: { specId, description, total, grade10, grade9, gemRate, nineRate } | null,
//     psaNote, soldLinks: [{ title, url }] }
//
// How a card is matched: eBay's Browse API search for the words typed, kept to listings whose titles hold
// those words. A graded copy's PSA cert number comes from its listing ("Certification Number" item
// specific, or the title). PSA's API then gives the cert's spec ID (cert lookup) and that spec's
// population by grade (spec pop lookup), which is where the gem rate comes from.
// Prices are live asking prices: eBay only gives sold prices through its limited-release Marketplace
// Insights API, so the page also links to eBay's and 130point's sold results for a check by eye.
//
// The PSA key is the Cloudflare secret PSA_TOKEN. It is only ever sent from here to api.psacard.com.
import { json, getDoc, putDoc, whoIs } from "../_lib/auth.js";
import { SPORTS_CARD_SINGLES, ebayGet, ebayProblem } from "../_lib/ebay.js";
import { gradeOf } from "../_lib/comps.js";
import { norm, words } from "../_lib/typos.js";

const PSA = "https://api.psacard.com/publicapi";
const PSA_DAILY = 90;                       // PSA's free tier allows 100 calls a day; keep a margin
const SEARCH_FRESH = 12 * 3600e3;           // a card's search is reused for 12 hours
const CERT_FRESH = 30 * 864e5;              // a cert's spec never changes; keep it a month
const POP_FRESH = 3 * 864e5;                // population moves slowly; refresh every 3 days

const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = (n) => (n == null ? null : Math.round(n * 100) / 100);
// Words that don't have to appear in a title for it to count as the same card.
const LOOSE = new Set(["the", "card", "rc", "rookie", "base", "psa", "raw", "and", "of"]);
const GRADED = /\b(psa|bgs|sgc|cgc|csg|tag|hga|beckett|graded|slab|slabbed)\b/i;
const NOT_A_SINGLE = /\b(lot|lots|break|pick your|you pick|choose|complete set|team set|box|pack|case|reprint|custom|digital|repack)\b/i;

function fits(title, need) {
  const t = " " + norm(title) + " ";
  return need.every((w) => t.includes(" " + w + " ") || (w.length > 3 && t.includes(w)));
}

// ---------- PSA ----------
async function psaCalls(env, add) {
  const key = "grade/psa-calls/" + new Date().toISOString().slice(0, 10);
  const d = (await getDoc(env, key)) || { n: 0 };
  if (add) { d.n += add; await putDoc(env, key, d); }
  return d.n;
}
async function psaGet(env, path) {
  if ((await psaCalls(env)) >= PSA_DAILY) throw new Error("PSA's daily limit for the site is used up. Try again tomorrow.");
  await psaCalls(env, 1);
  const r = await fetch(PSA + path, { headers: { authorization: "bearer " + env.PSA_TOKEN, accept: "application/json" } });
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch {}
  if (!r.ok) {
    const msg = (body && (body.Message || body.message)) || (typeof body === "string" ? body : "") || text.slice(0, 160);
    throw new Error("PSA said no (" + r.status + ")" + (msg ? ": " + msg : ""));
  }
  return body;
}
// Finds the first object anywhere in a PSA reply that has the given key (PSA nests its answers).
function dig(o, key, depth = 0) {
  if (!o || typeof o !== "object" || depth > 4) return null;
  if (key in o) return o;
  for (const v of Object.values(o)) { const f = dig(v, key, depth + 1); if (f) return f; }
  return null;
}
async function certInfo(env, cert) {
  const key = "grade/cert/" + cert;
  const c = await getDoc(env, key);
  if (c && c.at > Date.now() - CERT_FRESH) return c.v;
  const r = dig(await psaGet(env, "/cert/GetByCertNumber/" + cert), "SpecID");
  if (!r) throw new Error("PSA has no record of cert " + cert);
  const v = {
    specId: r.SpecID, grade: r.CardGrade || r.GradeDescription || "", year: r.Year || "", brand: r.Brand || "",
    subject: r.Subject || "", number: r.CardNumber || "", variety: r.Variety || "", category: r.Category || "",
    certPop: r.TotalPopulation ?? null, higher: r.PopulationHigher ?? null,
  };
  await putDoc(env, key, { v, at: Date.now() });
  return v;
}
async function specPop(env, specId) {
  const key = "grade/pop/" + specId;
  const c = await getDoc(env, key);
  if (c && c.at > Date.now() - POP_FRESH) return c.v;
  const reply = await psaGet(env, "/pop/GetPSASpecPopulation/" + specId);
  const p = dig(reply, "Grade10");
  if (!p) throw new Error("PSA sent no population for spec " + specId);
  const desc = dig(reply, "Description");
  const n = (k) => +p[k] || 0;
  // Every numbered grade (and half grades) counts toward the total; "Auth" (authentic, no grade) does not.
  let graded = 0;
  for (const [k, v] of Object.entries(p)) if (/^Grade\d+(Q|_5)?$/i.test(k) || /^Grade\d+\.5$/.test(k)) graded += +v || 0;
  const total = graded || n("Total");
  const v = {
    specId, description: desc?.Description || "", total, grade10: n("Grade10"), grade9: n("Grade9") + n("Grade9Q"),
    gemRate: total ? round((n("Grade10") / total) * 100) : null,
    nineRate: total ? round(((n("Grade9") + n("Grade9Q")) / total) * 100) : null,
  };
  await putDoc(env, key, { v, at: Date.now() });
  return v;
}

// ---------- eBay ----------
const aspectOf = (item, ...names) => {
  for (const n of names) {
    const a = (item.localizedAspects || []).find((x) => x.name.toLowerCase() === n.toLowerCase());
    if (a && a.value) return a.value;
  }
  return "";
};
// A PSA cert number from one listing: its item specifics first, then its title.
async function certFromListing(env, l) {
  const fromTitle = (String(l.title).match(/\bcert(?:ification)?\s*(?:#|no\.?|number)?\s*:?\s*(\d{7,10})\b/i) || [])[1];
  if (fromTitle) return fromTitle;
  try {
    const item = await ebayGet(env, "/buy/browse/v1/item/" + encodeURIComponent(l.id));
    const c = aspectOf(item, "Certification Number", "Cert Number", "Certification No.").replace(/\D/g, "");
    return c.length >= 7 && c.length <= 10 ? c : "";
  } catch { return ""; }
}

async function search(env, q) {
  const need = words(q).filter((w) => !LOOSE.has(w));
  const j = await ebayGet(env, "/buy/browse/v1/item_summary/search?" + new URLSearchParams({
    q: q.slice(0, 100), category_ids: SPORTS_CARD_SINGLES, limit: "200",
    filter: "buyingOptions:{FIXED_PRICE|AUCTION},priceCurrency:USD",
  }));
  const listings = (j.itemSummaries || []).map((it) => {
    const fixed = (it.buyingOptions || []).includes("FIXED_PRICE");
    const p = fixed ? it.price : (it.currentBidPrice || it.price);
    return { id: it.itemId, title: it.title || "", url: it.itemWebUrl, price: p?.value != null ? +p.value : null, auction: !fixed, bids: it.bidCount ?? 0 };
  }).filter((l) => l.price != null && !NOT_A_SINGLE.test(l.title) && fits(l.title, need));

  // Auctions with no bids yet say little about value, so prices use Buy It Now and auctions with bids.
  const priced = listings.filter((l) => !l.auction || l.bids > 0);
  const bucket = (test) => priced.filter((l) => test(l.title)).map((l) => l.price);
  const psa = (g) => (t) => gradeOf(t) === "PSA " + g;
  const lower = (t) => /^PSA (8\.5|8|7)$/.test(gradeOf(t)) || (!gradeOf(t) && /\bPSA\s?[1-6]\b/i.test(t));
  const sets = { raw: bucket((t) => !GRADED.test(t)), psa10: bucket(psa(10)), psa9: bucket(psa(9)), psa8: bucket(lower) };
  const prices = Object.fromEntries(Object.entries(sets).map(([k, a]) => [k, { median: round(median(a)), n: a.length, low: a.length ? Math.min(...a) : null }]));

  // A PSA cert number: look at the PSA-graded listings, 10s first, until one shows a cert.
  let cert = null;
  const graded = listings.filter((l) => /^PSA /.test(gradeOf(l.title))).sort((a, b) => (gradeOf(b.title) === "PSA 10") - (gradeOf(a.title) === "PSA 10"));
  for (const l of graded.slice(0, 5)) {
    const n = await certFromListing(env, l);
    if (n) { cert = { number: n, source: l.url, title: l.title }; break; }
  }

  const sq = encodeURIComponent(q);
  return {
    query: q,
    found: listings.length,
    listings: listings.slice(0, 6).map(({ title, url, price, auction }) => ({ title, url, price, auction })),
    prices, cert,
    soldLinks: [
      { title: "eBay sold, raw", url: `https://www.ebay.com/sch/i.html?_nkw=${sq}+-psa+-bgs+-sgc&_sacat=${SPORTS_CARD_SINGLES}&LH_Sold=1&LH_Complete=1` },
      { title: "eBay sold, PSA 10", url: `https://www.ebay.com/sch/i.html?_nkw=${sq}+psa+10&_sacat=${SPORTS_CARD_SINGLES}&LH_Sold=1&LH_Complete=1` },
      { title: "130point", url: `https://130point.com/sales/?search=${sq}` },
    ],
  };
}

export async function onRequestGet({ request, env }) {
  if (!(await whoIs(request, env))) return json({ error: "Sign in to search. You can still type the numbers in yourself." }, 401);
  const problem = ebayProblem(env);
  if (problem) return json({ error: problem }, 503);
  const q = String(new URL(request.url).searchParams.get("q") || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (words(q).length < 2) return json({ error: "Type a bit more: the year, set and player at least." }, 400);
  try {
    const key = "grade/q/" + norm(q);
    let out = null;
    const c = await getDoc(env, key);
    if (c && c.at > Date.now() - SEARCH_FRESH) out = c.v;
    else { out = await search(env, q); await putDoc(env, key, { v: out, at: Date.now() }); }

    // PSA: cert -> spec ID -> population by grade. Each step is remembered, so repeat searches cost nothing.
    let psa = null, psaNote = "";
    if (!env.PSA_TOKEN) psaNote = "PSA lookup is off: the site has no PSA_TOKEN secret yet.";
    else if (!out.cert) psaNote = "No PSA cert number turned up in the listings, so there's no PSA pop for this card.";
    else {
      try {
        const info = await certInfo(env, out.cert.number);
        const pop = await specPop(env, info.specId);
        psa = { ...pop, cert: out.cert.number, certGrade: info.grade,
          card: [info.year, info.brand, info.subject, info.number && "#" + info.number, info.variety].filter(Boolean).join(" ") };
      } catch (e) { psaNote = e.message; }
    }
    return json({ ...out, psa, psaNote });
  } catch (e) {
    return json({ error: e.message || "Search failed" }, 502);
  }
}
