// The Topps Heritage checklists (site/sets/<year>.js) for the server: reading them, the facts the public
// checklist pages print, and which cards in the shop belong to which checklist.
export const FIRST = 2001, LAST = 2026;
export const YEARS = Array.from({ length: LAST - FIRST + 1 }, (_, i) => LAST - i);

// year: [cards, short prints, rookies, last card number]. tests/heritage.test.js checks these against the files.
export const FACTS = {
  2026: [400, 100, 57, 400], 2025: [725, 125, 208, 725], 2024: [725, 125, 195, 725], 2023: [725, 125, 201, 725], 2022: [725, 125, 140, 725],
  2021: [725, 125, 136, 725], 2020: [725, 125, 69, 725], 2019: [725, 125, 82, 725], 2018: [725, 125, 83, 725], 2017: [725, 125, 82, 725],
  2016: [725, 100, 93, 725], 2015: [725, 100, 93, 725], 2014: [600, 75, 95, 600], 2013: [600, 75, 65, 600], 2012: [600, 75, 42, 675],
  2011: [500, 75, 50, 500], 2010: [501, 76, 28, 501], 2009: [720, 110, 113, 720], 2008: [720, 110, 84, 720], 2007: [494, 110, 43, 495],
  2006: [485, 101, 3, 485], 2005: [475, 87, 35, 475], 2004: [475, 90, 38, 475], 2003: [430, 80, 15, 430], 2002: [440, 90, 27, 446],
  2001: [406, 97, 22, 407],
};
// A well-known reason to open that year's list.
export const KNOWN_FOR = {
  2018: "Shohei Ohtani's rookie year", 2017: "Aaron Judge's rookie year", 2015: "Kris Bryant short print in the High Numbers",
  2012: "Bryce Harper rookie in the High Numbers", 2009: "Andrew McCutchen rookie", 2008: "Clayton Kershaw rookie in the High Numbers",
};

// Each file is one line of script that assigns a JSON object; a checklist only changes with a deploy.
export function parseSet(text) {
  const from = text.search(/\{"year":/);
  return JSON.parse(text.slice(from, text.lastIndexOf("}") + 1));
}
const sets = new Map();
// -> { teams, cards: [[number, player, team index, SP, RC], ...] }
export async function checklist(env, request, y) {
  if (!sets.has(y)) {
    const r = await env.ASSETS.fetch(new URL("/sets/" + y + ".js", request.url));
    if (!r.ok) throw new Error("no checklist for " + y);
    const d = parseSet(await r.text());
    sets.set(y, { teams: d.teams, cards: d.cards.map((c) => c.slice(0, 5)) });
  }
  return sets.get(y);
}

// [1,2,3,7] -> "#1-3, 7". "" when the numbers are too scattered to be worth reading.
export function ranges(nums, most = 8) {
  const runs = [];
  for (const n of nums) { const l = runs.at(-1); if (l && l[1] === n - 1) l[1] = n; else runs.push([n, n]); }
  return !runs.length || runs.length > most ? "" : "#" + runs.map(([a, b]) => (a === b ? a : a + "-" + b)).join(", ");
}

export const plain = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const words = (s) => plain(s).replace(/['’.]/g, "").split(/[^a-z0-9]+/).filter(Boolean);

// A shop title -> { y, n } when it says which Heritage card it is: the year, "Topps Heritage", a plain card number
// and the player's whole name. The name matters: Heritage football and the inserts reuse the same numbers.
export function heritageCard(title, listOf) {
  const t = String(title || ""), y = +(/\b(20\d\d)\b/.exec(t) || [])[1];
  if (!(y >= FIRST && y <= LAST) || !/\btopps heritage\b/i.test(t) || /\b(minors?|lot|you pick|pick your|complete set)\b/i.test(t)) return null;
  const n = +(/#\s?(\d{1,3})(?![\w-])/.exec(t) || [])[1];
  const card = n && (listOf(y) || []).find((c) => c[0] === n);
  if (!card) return null;
  const has = new Set(words(t));
  const named = card[1].replace(/\(.*?\)/g, "").split(/\s*\/\s*/).some((p) => { const w = words(p); return w.length && w.every((x) => has.has(x)); });
  return named ? { y, n, name: card[1], kind: kindOf(t, card[1]) } : null;
}
// What the title says beyond the card itself: "Dark Green Border", "Chrome", or "" for the plain base card.
function kindOf(title, name) {
  let s = title.replace(/\b20\d\d\b/, "").replace(/topps heritage/i, "").replace(/#\s?\d{1,3}(?![\w-])/, "").replace(/\((rc|sp)\)|\b(rc|sp|rookie|baseball|mlb|pack fresh|base)\b/gi, "");
  for (const w of words(name)) s = s.replace(new RegExp("(^|[^\\p{L}])" + [...w].map((c) => c + "[\\u0300-\\u036f'’.]*").join("") + "(?![\\p{L}])", "iu"), "$1");
  s = s.normalize("NFC").replace(/^[\s\-:,.]+|[\s\-:,.]+$/g, "").replace(/\s+-\s+|\s+/g, " ");
  return s.length <= 60 ? s : s.slice(0, 57) + "...";
}
