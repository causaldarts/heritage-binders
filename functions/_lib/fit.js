// "Fit": how well one listing matches the boxes, 0 to 100, with the reasons. Plain functions, tested in tests/.
//   Player   45  every part of the name in the title (a misspelling still counts most of it)
//   Card     40  the asked-for card words: year, set, 1st, parallel, grader, title words (misspelled ones count)
//   Auto      15  asked for an auto and the title says so (or eBay marks it autographed)
//   Minus        lots, reprints, customs, "read description"; listings naming the card words but not the player
import { dist, nameParts, typoVariants, words } from "./typos.js";

const JUNK = /\b(lot|lots|reprint|rp|custom|facsimile|digital|read description|not real|novelty|break|you pick|pick your|u pick|random)\b/i;
const AUTO = /\b(auto|autos|autograph|autographed|signed|signature|on[- ]card)\b/i;

// Is word w (or a near-miss spelling of it) in this set of title words?
function has(ws, w) {
  if (ws.has(w)) return "exact";
  if (w.length < 4 || /\d/.test(w)) return "";
  const lim = w.length >= 7 ? 2 : 1;
  for (const t of ws) if (t[0] === w[0] && Math.abs(t.length - w.length) <= lim && dist(t, w, lim) <= lim) return "near";
  return "";
}

// want: card words from the boxes (strings, may hold several words). finds: Sleepers tags on the item.
export function fitScore(title, { player = "", want = [], auto = "", finds = [] } = {}) {
  const ws = new Set(words(title));
  const why = [];
  let score = 0;

  const parts = nameParts(player);
  if (parts.length) {
    const hits = parts.map((p) => has(ws, p));
    const got = hits.reduce((a, h) => a + (h === "exact" ? 1 : h === "near" ? 0.8 : 0), 0) / parts.length;
    const missingLabel = finds.some((f) => /not in title|listed as/i.test(f.text));
    const pts = got === 0 && missingLabel ? 30 : Math.round(45 * got);
    score += pts;
    why.push(got === 1 ? "Player in title" : got > 0 ? "Player name close" : missingLabel ? "Player only in eBay's details" : "Player not found");
  } else score += 45;

  const wantWords = want.flatMap((w) => words(w)).filter((w, i, a) => a.indexOf(w) === i);
  if (wantWords.length) {
    const got = wantWords.filter((w) => has(ws, w));
    score += Math.round(40 * got.length / wantWords.length);
    const miss = wantWords.filter((w) => !got.includes(w));
    why.push(miss.length ? "Missing: " + miss.join(", ") : "All card words");
  } else score += 40;

  if (auto === "yes") {
    if (AUTO.test(title)) { score += 15; why.push("Says auto"); }
    else if (finds.some((f) => /auto not in title/i.test(f.text))) { score += 12; why.push("Auto per eBay"); }
    else why.push("No auto word");
  } else score += 15;

  if (JUNK.test(title)) { score -= 30; why.push("Lot, reprint or custom"); }
  return { fit: Math.max(0, Math.min(100, score)), fitWhy: why };
}

// Broad net, plain search: each name part and each card word OR'd with its likeliest misspellings,
// so "(michael, micheal, michal...) (young, yung...)" finds the typo listings in the same one search.
export function broadQuery(player, extra, perWord = 12) {
  const group = (w, n) => { const v = typoVariants(w, n); return v.length ? "(" + [w, ...v].join(", ") + ")" : w; };
  const name = words(player).map((w) => (nameParts(w).length ? group(w, perWord) : w));
  const card = words(extra).map((w) => (w.length >= 5 && !/\d/.test(w) ? group(w, 6) : w));
  return [...name, ...card].join(" ");
}

// Narrow net, plain search: the title must hold every name part and every card word, spelled right.
export function narrowKeep(title, player, want) {
  const ws = new Set(words(title));
  return [...nameParts(player), ...want.flatMap((w) => words(w))].every((w) => ws.has(w));
}

// "Glove Score": how big a card it is, 0 to 100, from the title (and Sleepers' "Auto not in title").
// A rookie patch auto, game used, is 100 on its own: Rookie 25 + Auto 30 + Patch 30 + Game used 15.
//   Rookie / 1st Bowman  25      Auto: on-card 35, not said 30, sticker 22, cut 20 (see autoKind)
//   Patch (RPA)          30      Relic, jersey, bat  20
//   Memorabilia kind:  game worn / game used +15, player worn / game issued +7, event worn or "napkin" (not said) +0
//   Numbered: 1/1 or /5 25, /25 20, /99 15, any other /xx 10   Unnumbered parallel  5
//   Gem mint grade (PSA 10, BGS 9.5+, SGC 10)  10              other grade           4
export function gloveScore(title, finds = [], { autoFormat = "" } = {}) {
  const t = String(title || "");
  const parts = [];
  const add = (pts, label) => parts.push({ pts, label });
  const rpa = /\bRPA\b/i.test(t);
  if (rpa || /\b(RC|rookie|rookies|1st bowman|1st edition|first bowman)\b/i.test(t) || /\b1st\b.*\b(auto|chrome|bowman)\b|\b(bowman|chrome)\b.*\b1st\b/i.test(t)) add(25, "Rookie");
  if (rpa || /\b(auto|autos|autograph|autographed|signed|signature|on[- ]card)\b/i.test(t) || finds.some((f) => /auto not in title/i.test(f.text))) {
    const k = autoKind(t, autoFormat);
    add(k.pts, k.label);
  }
  if (rpa || /\b(patch|patches|logo ?man|laundry tag|nameplate|jumbo patch)\b/i.test(t)) add(30, "Patch");
  else if (/\b(relic|jersey|bat|memorabilia|swatch|mem|game[- ]used material|uniform)\b/i.test(t)) add(20, "Relic");
  const mem = parts.some((p) => p.label === "Patch" || p.label === "Relic") || /\b(game|player|event)[- ](used|worn|issued)\b/i.test(t);
  if (mem) {
    const m = memTier(t);
    add(m.pts, m.label);
  }
  const serial = numberedTo(t);
  if (serial) add(serial <= 5 ? 25 : serial <= 25 ? 20 : serial <= 99 ? 15 : 10, serial === 1 ? "1/1" : "/" + serial);
  else if (/\b(refractor|prizm|gold|orange|red|blue|green|purple|black|sapphire|atomic|shimmer|mojo|wave|lava|speckle|x-?fractor|holo|parallel)\b/i.test(t)) add(5, "Parallel");
  const g = t.match(/\b(PSA|BGS|SGC|CGC|TAG|CSG)\s?(10|9\.5|9|8\.5|8|7)\b/i);
  if (g) add(+g[2] === 10 || (/bgs/i.test(g[1]) && +g[2] >= 9.5) ? 10 : 4, g[1].toUpperCase() + " " + g[2]);
  const score = Math.min(100, parts.reduce((a, p) => a + p.pts, 0));
  return { glove: score, gloveWhy: parts.map((p) => p.label + " +" + p.pts) };
}
// Print run from "/25", "1/1", "#'d to 50", "superfractor"; years like /2024 don't count.
export function numberedTo(t) {
  if (/\b(1\/1|one of one|superfractor|printing plate)\b/i.test(t)) return 1;
  const m = String(t).match(/(?:\/\s?|#'?d (?:to |out of )?|numbered (?:to )?)(\d{1,4})\b/i);
  if (!m) return 0;
  const n = +m[1];
  return n >= 1900 && n <= 2099 ? 0 : n;
}

// What the memorabilia is. Game-worn beats player-worn (worn by him, not in a game) beats "napkin":
// event-worn, photo-shoot or unstated swatches, which are most modern patches and relics.
export function memTier(t) {
  t = String(t || "");
  if (/\b(not|non|no)[- ]game[- ](used|worn)\b|\b(event|photo[- ]?shoot|workout|rookie premiere)[- ]?(worn|used)?\b|\bnapkin\b/i.test(t))
    return { pts: 0, label: "Event-worn / napkin" };
  if (/\b(game[- ](used|worn)|gu|gw|mlb authenticated|team[- ]issued game)\b/i.test(t)) return { pts: 15, label: "Game worn" };
  if (/\b(player[- ](worn|used)|game[- ]issued|pw)\b/i.test(t)) return { pts: 7, label: "Player worn" };
  return { pts: 0, label: "Napkin (not said game-worn)" };
}

// On-card ("hard signed") autos beat sticker autos. In order: eBay's own Autograph Format item specific when
// the search could read it, then the title's words, then what a product is known for (1st Bowman Chrome and
// Bowman Draft Chrome prospect autos, Heritage Real One and Topps Chrome rookie autos are on-card; Panini
// Prizm, Select, Optic, Mosaic and Donruss autos are mostly stickers).
export function autoKind(title, format = "") {
  const t = String(title || "");
  if (/hard|on[- ]?card|in[- ]?person/i.test(format)) return { pts: 35, label: "On-card auto" };
  if (/cut/i.test(format)) return { pts: 20, label: "Cut auto" };
  if (/sticker|label/i.test(format)) return { pts: 22, label: "Sticker auto" };
  if (/\b(on[- ]?card|hard[- ]?signed|in[- ]person|ip auto|ttm)\b/i.test(t)) return { pts: 35, label: "On-card auto" };
  if (/\bcut (auto|signature)\b/i.test(t)) return { pts: 20, label: "Cut auto" };
  if (/\bsticker\b/i.test(t)) return { pts: 22, label: "Sticker auto" };
  if (/\b(CPA|CDA|BCPA|BDPA|BPA|CRA)-?\s?[A-Z]{0,3}\d*\b/.test(t) || /\bbowman\b.*\bchrome\b|\bchrome\b.*\bbowman\b/i.test(t) && /\b(1st|prospect|draft)\b/i.test(t)
    || /\breal one\b/i.test(t) || /\btopps chrome\b.*\b(rookie|rc)\b.*\bauto|\btopps chrome\b.*\bauto.*\b(rookie|rc)\b/i.test(t))
    return { pts: 35, label: "On-card auto (usual for this set)" };
  if (/\b(prizm|select|optic|mosaic|donruss|absolute)\b/i.test(t)) return { pts: 22, label: "Sticker auto (usual for this set)" };
  return { pts: 30, label: "Auto" };
}
