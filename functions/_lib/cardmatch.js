// Finds a card from its photo with eBay's image search (Browse API, the same free keys as the rest of the site):
// live single-card listings whose pictures look like it. Sellers' titles agree on what the card is far more often
// than any one of them is right, so the suggested name is the title that has the most of what the others say.
import { SPORTS_CARD_SINGLES, appToken, bigImage } from "./ebay.js";
import { gradeOf } from "./comps.js";
import { words } from "./typos.js";

const LOT = /\b(lot|lots|break|pick your|you pick|u pick|choose|complete set|team set|repack|reprint|custom|digital)\b/i;
const JUNK = /\b(hot|invest|investment|look|wow|l@@k|read|see (pics|photos|description)|free ship(ping)?|fast ship(ping)?|ships? free|gem mint|gem|mint|nm-?mt|nm|mt|near mint|ready|beautiful|nice|rare|hof|🔥)\b/gi;
const GRADE = /\b(PSA|BGS|SGC|CGC|CSG|TAG|HGA|Beckett)\s?(GEM\s?(MINT|MT)\s?)?\d+(\.5)?\b/gi;

// A listing title as a card name: no sales talk, no other copy's serial number (12/99 becomes /99).
export function nameFrom(title, keepGrade) {
  let t = String(title || "").replace(/[^\x20-\x7e\u00c0-\u024f]/g, " ").replace(/\b(\d{1,4})\s?\/\s?(\d{1,4})\b/g, (m, a, b) => (/^(19|20)\d\d$/.test(a) ? m : "/" + b));
  if (!keepGrade) t = t.replace(GRADE, " ");
  return t.replace(JUNK, " ").replace(/[^\w#/.'&\u00c0-\u024f -]/g, " ").replace(/\s[-./&'](?=\s|$)/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}
export function bestName(titles) {
  const top = titles.slice(0, 12);
  if (!top.length) return "";
  const graded = top.filter((t) => gradeOf(t)).length * 2 > top.length;
  const names = top.map((t) => nameFrom(t, graded)), sets = names.map((n) => new Set(words(n)));
  const share = (w) => sets.filter((s) => s.has(w)).length / sets.length;
  // Early results look most alike, so they win ties.
  const score = sets.map((s, i) => [...s].reduce((a, w) => a + share(w) - 0.4, 0) - i * 0.05);
  return names[score.indexOf(Math.max(...score))];
}
// b64: the card's front as base64 JPEG. -> { title, matches: [{ title, image, url, price }] }
export async function matchCard(env, b64) {
  const r = await fetch("https://api.ebay.com/buy/browse/v1/item_summary/search_by_image?" + new URLSearchParams({ category_ids: SPORTS_CARD_SINGLES, limit: "30" }), {
    method: "POST",
    headers: { authorization: "Bearer " + (await appToken(env)), "content-type": "application/json", "X-EBAY-C-MARKETPLACE-ID": "EBAY_US" },
    body: '{"image":"' + b64 + '"}',
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("eBay's photo search didn't work (" + r.status + ")" + (j.errors?.[0]?.message ? ": " + j.errors[0].message : "."));
  const list = (j.itemSummaries || []).filter((it) => it.title && !LOT.test(it.title)), seen = new Set(), matches = [];
  for (const it of list) {
    const title = nameFrom(it.title, true), key = [...new Set(words(title))].sort().join(" "), image = bigImage(it.image?.imageUrl || it.thumbnailImages?.[0]?.imageUrl);
    if (!title || seen.has(key) || !/^https:\/\//.test(image)) continue;
    seen.add(key);
    matches.push({ title, image: image.replace("/s-l500.", "/s-l225.") });
    if (matches.length === 8) break;
  }
  return { title: bestName(list.map((it) => it.title)), matches };
}
