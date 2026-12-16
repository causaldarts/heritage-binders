// Spelling helpers for Auction Watch "Sleepers": misspellings of a player's name, and hobby words
// (Bowman, Refractor, Autograph...) spelled wrong in a title. Plain functions, no eBay calls, so
// they can be tested on their own (tests/typos.test.js).

// Lower case, accents off (Acuña -> acuna), letters and digits only.
export const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const words = (s) => norm(s).split(" ").filter(Boolean);

// Damerau-Levenshtein (optimal string alignment): letters added, dropped, changed or swapped.
export function dist(a, b, cap = 3) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv"]);
// The parts of a name worth misspelling: "Jackson Chourio" -> ["jackson", "chourio"]; Jr. and initials left out.
export const nameParts = (name) => words(name).filter((w) => w.length >= 3 && !SUFFIXES.has(w));

// Likely misspellings of one word, most likely first. Sound-alike swaps first (ie/ei, ph/f, c/k...),
// then two letters swapped, a letter dropped, a vowel changed and a letter doubled or undoubled.
const SOUND = [["ie", "ei"], ["ei", "ie"], ["ae", "ea"], ["ea", "ae"], ["ph", "f"], ["f", "ph"], ["ck", "k"], ["ck", "c"], ["k", "c"], ["c", "k"],
  ["z", "s"], ["s", "z"], ["y", "i"], ["i", "y"], ["ou", "o"], ["ou", "u"], ["oo", "u"], ["j", "g"], ["g", "j"], ["x", "ks"],
  ["qu", "q"], ["v", "b"], ["b", "v"], ["ll", "y"], ["th", "t"], ["t", "th"], ["w", "v"], ["h", ""], ["e", ""]];
const VOWELS = "aeiouy";
export function typoVariants(word, max = 30) {
  const w = norm(word).replace(/ /g, "");
  if (w.length < 3) return [];
  const out = [];
  const add = (v) => { if (v && v !== w && v.length >= 3 && !out.includes(v)) out.push(v); };
  for (const [from, to] of SOUND) {
    for (let i = w.indexOf(from, 1); i > 0; i = w.indexOf(from, i + 1)) add(w.slice(0, i) + to + w.slice(i + from.length));
  }
  for (let i = 1; i < w.length - 1; i++) if (w[i] !== w[i + 1]) add(w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2));
  for (let i = 0; i < w.length; i++) if (w[i] === w[i + 1]) add(w.slice(0, i) + w.slice(i + 1));      // "Hollidday" -> "holliday"
  for (let i = 1; i < w.length; i++) add(w.slice(0, i) + w.slice(i + 1));                                 // a letter dropped
  for (let i = 1; i < w.length; i++) if (VOWELS.includes(w[i])) for (const v of "aeiou") add(w.slice(0, i) + v + w.slice(i + 1));
  for (let i = 1; i < w.length; i++) if (!VOWELS.includes(w[i]) && w[i] !== w[i - 1] && w[i] !== w[i + 1]) add(w.slice(0, i + 1) + w[i] + w.slice(i + 1));
  return out.slice(0, max);
}

// Hobby words sellers misspell. A title word one letter away from one of these (two for long words),
// and not a real word itself, gets flagged: "Bowmen", "Refactor", "Autograpgh", "Chrom".
export const HOBBY = ["bowman", "chrome", "refractor", "autograph", "autographed", "prospect", "prospects", "rookie", "topps", "heritage",
  "draft", "sapphire", "superfractor", "xfractor", "atomic", "shimmer", "parallel", "numbered", "patch", "relic", "panini", "prizm",
  "select", "optic", "donruss", "mosaic", "chronicles", "stadium", "finest", "inception", "tribute", "sterling", "museum", "signature",
  "signed", "certified", "authentic", "variation", "speckle", "orange", "purple", "yellow", "silver", "refractors", "update", "series",
  "gallery", "allen", "ginter", "bowmans", "platinum", "transcendent", "dynasty", "triple", "threads", "diamond", "reptilian", "lunar"];
// Real words close to a hobby word, never flagged.
const REAL = new Set([...HOBBY, "greene", "golden", "colored", "patches", "printing", "signs", "sign", "updates", "drafted", "stadiums",
  "topper", "selects", "serial", "senior", "allan", "rookies", "finesse", "tribune", "museums", "relics", "patched", "tipps", "stops"]);
const stem = (w) => w.replace(/(ed|es|s)$/, "");
export function hobbyTypos(title, skip = []) {
  const found = [];
  const avoid = new Set(skip.map(norm));
  for (const t of new Set(words(title))) {
    if (t.length < 4 || REAL.has(t) || avoid.has(t) || /\d/.test(t)) continue;
    for (const h of HOBBY) {
      if (t === h || t.startsWith(h) || stem(t) === stem(h)) continue;
      const lim = h.length >= 8 ? 2 : 1;
      if (Math.abs(t.length - h.length) <= lim && dist(t, h, lim) <= lim) { found.push({ wrong: t, right: h }); break; }
    }
  }
  return found;
}

// Misspellings of the player's name in a title: "Micheal Young" for Michael Young.
// Returns [{ wrong, right }] for each part of the name that is spelled wrong (and nowhere spelled right).
export function nameTypos(title, player) {
  const parts = nameParts(player);
  const ws = new Set(words(title));
  const out = [];
  for (const p of parts) {
    if (ws.has(p)) continue;
    const lim = p.length >= 7 ? 2 : 1;
    // Two letters off only counts when the first letter matches ("Micheal"), so "Yong" fits Young but "Long" doesn't.
    const hit = [...ws].find((t) => { const d = dist(t, p, lim); return t.length >= 3 && d <= lim && (d <= 1 ? t[0] === p[0] || t.length >= 5 : t[0] === p[0]); });
    if (hit && !parts.includes(hit)) out.push({ wrong: hit, right: p });
  }
  // Every other part must be there, spelled right, or it's probably a different player.
  return out.length && parts.filter((p) => ws.has(p)).length + out.length === parts.length ? out : [];
}
// Name run together: "MichaelYoung".
export const nameJoined = (title, player) => { const j = nameParts(player).join(""); return j.length > 6 && words(title).includes(j); };

// Words that mean the card is signed.
export const SAYS_AUTO = /\b(auto|autos|autograph|autographs|autographed|signed|signature|signatures|au|on[- ]card|sig|sigs|ink|ssp auto)\b/i;
