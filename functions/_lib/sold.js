// Sold comps for one Auction Watch listing, from CompSniper (secret COMPSNIPER_API_KEY).
// Quick (the Comps button): sold eBay listings for the card's own words (year, set, player, number,
//   parallel, auto; up to 240 sales), grouped by grade from the titles. 1 request.
// Deep ("Go deeper"): eBay's own card match for the listing gives the PSA spec, then PSA's 12-month sales
//   for that exact card by grade, its ungraded sales, its 50 newest sales and its PSA population. 2 requests.
//   When eBay has no card match, it says so and the quick answer stands (1 request spent).
// Each counts as one lookup against the person's day. Answers are kept three days, per listing and (quick)
// per card, so another listing of the same card at the same grade answers at once.
// Only the listing's own grade is shown: a raw listing gets raw sales, a PSA 10 gets PSA 10 sales
// (2026-12-21: what a raw card would bring graded belongs on /grade, not here).
import { getDoc, putDoc } from "./auth.js";
import { ebayGet } from "./ebay.js";
import { gradeOf, parallelOf } from "./comps.js";
import { cs, csCard, gradeNum, listOf, metered, usage } from "./compsniper.js";

const DAY = 24 * 3600e3;
// Three days for a card with sales; one day for "nothing found", so a first sale shows up sooner.
const fresh = (c) => c && c.at > Date.now() - (c.v?.rows?.length ? 3 : 1) * DAY;
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = (n) => (n == null || !isFinite(n) ? null : Math.round(n * 100) / 100);
const GRADED = /\b(psa|bgs|sgc|cgc|csg|tag|hga|beckett|graded|slab|slabbed)\b/i;
const aspect = (item, ...names) => {
  for (const n of names) {
    const a = (item.localizedAspects || []).find((x) => x.name.toLowerCase() === n.toLowerCase());
    if (a && a.value) return a.value;
  }
  return "";
};
const stats = (prices) => ({ n: prices.length, median: round(median(prices)), low: prices.length ? Math.min(...prices) : null, high: prices.length ? Math.max(...prices) : null });
// Grade rows in a steady order: Raw first, then PSA 10, 9, 8 ... then other graders.
const order = (g) => (g === "Raw" ? -1 : /^PSA /.test(g) ? 20 - parseFloat(g.slice(4)) : 100 - (parseFloat(g.split(" ")[1]) || 0));

export function soldProblem(env) {
  return env.COMPSNIPER_API_KEY ? "" : "Sold prices need the COMPSNIPER_API_KEY secret in Cloudflare.";
}

// who: the signed-in person (whoIs); their daily pull limit applies, except to saved answers.
export async function soldFor(env, itemId, who = { role: "owner" }, { deep = false } = {}) {
  const legacy = String(itemId).split("|")[1] || String(itemId).replace(/\D/g, "");
  if (!/^\d{9,15}$/.test(legacy)) throw new Error("That isn't an eBay listing number.");
  const key = "aw/sold/" + (deep ? "deep/" : "quick/") + legacy;
  const c = await getDoc(env, key);
  if (fresh(c)) return { ...c.v, saved: true, savedAt: c.at, usage: await usage(env, who) };
  const item = await ebayGet(env, "/buy/browse/v1/item/" + encodeURIComponent(itemId)).catch(() => null);
  const grade = listingGrade(item);
  const keyword = deep ? "" : soldWords(item, grade);
  const cardKey = keyword && "aw/sold/card/" + (grade + " " + keyword).toLowerCase().replace(/[^a-z0-9/.#-]+/g, "_").slice(0, 160);
  const same = cardKey ? await getDoc(env, cardKey) : null;
  if (fresh(same)) return { ...same.v, saved: true, savedAt: same.at, usage: await usage(env, who) };
  let out;
  if (deep && grade !== "Raw" && !/^PSA /.test(grade)) {
    out = { source: "none", grade, note: "Going deeper uses PSA's sales, so it only covers raw and PSA-graded cards." };
  } else {
    out = await metered(env, who, (e) => (deep ? deepPull(e, legacy) : quickPull(e, keyword)));
    out = onlyGrade(out, grade);
  }
  await putDoc(env, key, { v: out, at: Date.now() });
  if (cardKey) await putDoc(env, cardKey, { v: out, at: Date.now() });
  return { ...out, usage: await usage(env, who) };
}

// The listing's grade: eBay's grader and grade item specifics, else the title. "Raw" when ungraded.
const GRADERS = [[/psa|professional sports authenticator/i, "PSA"], [/bgs|beckett/i, "BGS"], [/sgc/i, "SGC"], [/cgc|csg/i, "CGC"], [/tag/i, "TAG"]];
export function listingGrade(item) {
  if (!item) return "Raw";
  const who = aspect(item, "Professional Grader"), g = aspect(item, "Grade");
  const name = (GRADERS.find(([re]) => re.test(who)) || [])[1];
  if (name && /^\d+(\.5)?$/.test(g.trim())) return name + " " + g.trim();
  const t = gradeOf(item.title);
  if (t) return t;
  const m = String(item.title || "").match(/\b(PSA|BGS|SGC|CGC|TAG)\s?(\d+(?:\.5)?)\b/i);
  if (m) return m[1].toUpperCase() + " " + m[2];
  return /^yes/i.test(aspect(item, "Graded")) || GRADED.test(item.title || "") ? "Graded" : "Raw";
}
// Keep only the rows and sales at the listing's grade.
function onlyGrade(out, grade) {
  if (!out || !out.rows) return { ...out, grade };
  const same = (g) => String(g || "").toLowerCase() === grade.toLowerCase();
  return { ...out, grade, rows: out.rows.filter((r) => same(r.grade)), sales: (out.sales || []).filter((x) => same(x.grade)) };
}

async function deepPull(env, legacy) {
  let out = null;
  const d = await cs(env, "/items/details", { itemId: legacy, priceGuide: "true" });
  const specId = d?.priceGuide?.psa?.specId;
  if (specId) {
    const p = await cs(env, "/psa/card", { specId: String(specId), timeRange: "12", count: "50" });
    if (p) {
      const recent = (p.items || []).filter((x) => !x.possibleMismatch && +x.salePrice > 0);
      const raw = recent.filter((x) => /ungraded/i.test(x.gradingCompany || "")).map((x) => +x.salePrice);
      const rows = (p.priceByGrade || []).filter((x) => (x.sales ?? 0) > 0).map((x) => ({
        grade: "PSA " + x.grade, n: x.sales, median: null, average: round(+x.averagePrice), low: round(+x.minPrice), high: round(+x.maxPrice),
        latest: round(+x.latestPrice), outliers: !!x.outliersLikely,
      }));
      for (const r of rows) {
        const g = gradeNum(r.grade), mine = recent.filter((x) => /psa/i.test(x.gradingCompany || "") && gradeNum(x.grade) === g).map((x) => +x.salePrice);
        if (mine.length >= 3) r.median = round(median(mine));
      }
      if (raw.length) rows.unshift({ grade: "Raw", ...stats(raw), recentOnly: true });
      const total = +p.population?.total || 0;
      out = {
        source: "psa", card: csCard(p.card || d.priceGuide.card, specId), months: p.timeRangeMonths ?? 12,
        rows: rows.sort((a, b) => order(a.grade) - order(b.grade)),
        pop: total ? { total, gemRate: p.population.gemRate != null ? round(+p.population.gemRate) : null } : null,
        sales: recent.slice(0, 30).map((x) => ({
          date: x.saleDate || null, price: +x.salePrice, grade: /ungraded/i.test(x.gradingCompany || "") ? "Raw" : [x.gradingCompany, x.grade].filter(Boolean).join(" "),
          type: x.saleType || "", where: x.marketplace || "", url: /^https:\/\//.test(x.url || "") ? x.url : "",
        })),
      };
    }
  }
  return out || { source: "none", note: "eBay has no exact card match for this listing, so there's no PSA breakdown. The quick comps above are the best there is." };
}

// The card's own words, this parallel included, and the grade when it's graded.
function soldWords(item, grade) {
  const season = item ? aspect(item, "Season", "Year Manufactured") : "", set = item ? aspect(item, "Set") : "";
  const par = item ? aspect(item, "Parallel/Variety") || parallelOf(item.title) : "";
  const words = item ? [set.includes(season) ? "" : season, set, aspect(item, "Player/Athlete", "Player"), aspect(item, "Card Number") && "#" + aspect(item, "Card Number").replace(/^#/, ""),
    par && !/^base$/i.test(par) ? par : "", /^yes/i.test(aspect(item, "Autographed")) ? "auto" : "", /^[A-Z]+ \d/.test(grade) ? grade : ""].filter(Boolean).join(" ") : "";
  const keyword = (words.split(/\s+/).length >= 3 ? words : item?.title || words).slice(0, 100).trim();
  if (!keyword) throw new Error("Couldn't read this listing from eBay to search its sales.");
  return keyword;
}
async function quickPull(env, keyword) {
  const j = await cs(env, "/scrape", { keyword, ebaySite: "ebay.com" });
  const list = listOf(j).map((l) => ({ title: l.title || "", price: +(l.soldPrice ?? l.price) || 0, date: l.endedAt || l.soldDate || null, url: /^https:\/\//.test(l.url || "") ? l.url : "",
    grade: gradeOf(l.title) || (GRADED.test(l.title || "") || /graded/i.test(l.condition || "") ? "Graded" : "Raw") })).filter((l) => l.price > 0);
  const groups = {};
  for (const l of list) (groups[l.grade] ||= []).push(l.price);
  return {
    source: "ebay", keyword, match: j?.matchQuality || "", card: null, pop: null,
    rows: Object.entries(groups).map(([grade, a]) => ({ grade, ...stats(a) })).sort((a, b) => order(a.grade) - order(b.grade)),
    sales: list.slice(0, 30).map(({ title, ...x }) => ({ ...x, title })),
  };
}
