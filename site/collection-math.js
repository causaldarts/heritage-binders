// The thinking behind /collection: reading the owner's spreadsheet, pricing a card with the ranker's model, and telling
// which card a sale was. Runs in the browser (and in tests/collection.test.js).
import { nameKey, view } from "./ranker-math.js?v=173402d7";

const plain = (s) => String(s ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const spaced = (s) => " " + plain(s).replace(/\b(jr|sr|ii|iii)\b\.?/g, " ").replace(/['’.]/g, "").replace(/[^a-z0-9]+/g, " ").trim() + " ";
// Team names that hold a colour would read as a parallel ("Red Sox", "Blue Jays").
const TEAMS = /\b(red sox|white sox|blue jays|reds|diamondbacks|d-?backs|rockies|angels|astros|athletics|a's|braves|brewers|cardinals|cubs|dodgers|giants|guardians|indians|mariners|marlins|mets|nationals|orioles|padres|phillies|pirates|rangers|rays|royals|tigers|twins|yankees)\b/g;

// ---------- what a card's text says ----------
const COLORS = ["blackwhite", "superfractor", "firefractor", "purple", "aqua", "blue", "green", "yellow", "gold", "orange", "black", "red", "pearl", "pink", "silver", "fuchsia", "rose", "bronze", "teal", "white"];
const FINISHES = [["mini-diamond", /\bmini[- ]?diamonds?\b/], ["x-fractor", /\bx-?fractors?\b/], ["raywave", /\bray ?wave\b/], ["wave", /\bwave\b/], ["lava", /\blava\b/], ["shimmer", /\bshimmer\b/], ["sapphire", /\bsapphire\b/],
  ["reptilian", /\breptilian\b/], ["speckle", /\bspeckled?\b/], ["sparkle", /\bsparkles?\b/], ["grass", /\bgrass\b/], ["hta", /\bhta\b/], ["atomic", /\batomic\b/], ["mojo", /\bmojo\b/], ["packfractor", /\bpack-?fractor\b/], ["lunar", /\blunar\b/], ["logofractor", /\blogo-?fractor\b/], ["variation", /\b(variation|image var|ssp)\b/],
  ["popcorn", /\bpop ?corn\b/], ["peanuts", /\bpeanuts?\b/], ["sunflower", /\bsunflower\b/], ["bubblegum", /\b(bubble ?gum|gum ?balls?)\b/], ["international", /\binternational\b/], ["inscription", /\b(insc|inscri\w+|my 1st bowman)\b/], ["plate", /\bprinting plate\b/], ["ink", /\b(gold|red) ink\b/], ["relic", /\b(relic|patch|jersey|memorabilia)\b/]];
const PRODUCTS = ["topps", "bowman", "panini", "donruss", "optic", "prizm", "select", "mosaic", "heritage", "finest", "sterling", "draft", "update", "stadium", "allen", "gypsy", "inception", "tribute", "museum", "platinum", "archives", "fire", "gallery", "leaf", "fleer", "upper", "cosmic", "best", "university", "hoops", "now"];
export function read(text, player = "") {
  let t = plain(text);
  const name = spaced(player).trim();
  if (name) t = t.replace(name, " ");                       // "Jackson Blue" isn't a blue parallel
  t = t.replace(TEAMS, " ").replace(/\b(black (&|and|\/) white|b ?(&|\/) ?w)\b/g, "blackwhite");
  const year = (/\b(19[5-9]\d|20[0-4]\d)\b/.exec(t) || [])[1] || "";
  const serial = (/(?:^|[\s#(x])\d{0,4}\/(\d{1,4})(?![\d/])/.exec(t) || /\b(?:numbered|#'?d) (?:to )?(\d{1,4})\b/.exec(t) || [])[1] || "";
  const g = /\b(psa|bgs|sgc|cgc|tag)\b[^0-9]{0,12}(10|[1-9](?:\.5)?)\b/.exec(t), grade = g ? g[1] + g[2] : "";
  const code = (/\b((?:b?cpa|bcp|bdc|bd|bp|b?cda|cra|bspa)-?[a-z0-9]{1,5})\b/.exec(t) || /#\s?([a-z]{0,6}-?[a-z0-9]{1,6})\b(?!\/)/.exec(t) || [])[1]?.replace(/-/g, "") || "";
  const auto = /\b(autos?|autograph\w*|signed|signatures?)\b/.test(t) || /\b(b?cpa|b?cda|bspa)-?[a-z]{1,4}\b/.test(t);
  const marks = new Set([...COLORS.filter((c) => new RegExp(`\\b${c}\\b`).test(t)), ...FINISHES.filter(([, r]) => r.test(t)).map(([n]) => n)]);
  const refractor = /\brefractors?\b/.test(t);
  if (/\bsuper ?fractor\b/.test(t)) marks.add("superfractor");
  return { t: spaced(t), year, serial, grade, code, auto, marks, refractor, chrome: /\bchrome\b/.test(t), products: PRODUCTS.filter((p) => new RegExp(`\\b${p}\\b`).test(t)) };
}

// ---------- model value ----------
// What a parallel of a 1st Bowman auto sells for against the same player's base auto: [Bowman, Bowman Chrome, Bowman Draft].
// Median of recent raw sales across players in the three 2025 releases, recalculated Dec 17, 2026:
// https://prospectpulsev1.com/articles/2025-bowman-variation-guide-every-parallel-ranked/
export const TIMES_SOURCE = "https://prospectpulsev1.com/articles/2025-bowman-variation-guide-every-parallel-ranked/";
const TIMES = {
  "refractor": [1.7, 1.6, 1.9], "speckle": [2.1, 2.2], "purple": [2.4, 1.9, 2.5], "sapphire": [2.6, 3.7, 3.6], "aqua lava": [, , 3], "hta": [2.2, 2.2, 2.6],
  "blue": [4.9, 4.6, 6.5], "blue wave": [, , 4], "blue x-fractor": [3.4], "blue reptilian": [, 2.7], "blue raywave": [, 3], "mini-diamond": [3.4, 3.5],
  "green": [3.8, 4.1, 4.9], "green sapphire": [3.9, 5.3, 4.8], "green lava": [3.3, 3.6, 4.2], "green shimmer": [3.4], "green grass": [3.6], "green reptilian": [3.6, 3.5],
  "yellow": [5.6, 5.8, 6.4], "sparkle": [, , 8.2], "gold": [11.6, 11.8, 14.6], "gold shimmer": [7.8, 8.5, 9.8], "gold sapphire": [9.5, 10.9, 11.4], "gold lava": [7.3], "gold wave": [, , 9.5], "gold mini-diamond": [, 7.8], "gold ink": [, , 49],
  "orange": [14.9, 20.2, 24.6], "orange shimmer": [12.2, 12.7], "orange wave": [11.8, 13.2, 15.8], "orange sapphire": [12.9, 16.7, 19.3],
  "black": [25.4, 27, 34.5], "black x-fractor": [20.9, , 28.8], "black sapphire": [24.8, 28.9, 32.6], "black reptilian": [, 21.8], "pearl": [22],
  "red": [52.2, 56.9, 82.7], "red lava": [43.9, , 57], "red x-fractor": [37, , 45.5], "red sapphire": [43.1, 39.7, 50.7], "red shimmer": [, 34.3], "red wave": [, 42.7], "red reptilian": [, 36.1],
  "sunflower": [26.2, 25.7, 34.5], "popcorn": [27.4, 26.4, 34.1], "peanuts": [27.2, 26.4, 34.8], "bubblegum": [28, 27, 39.7], "international": [, 42],
  "firefractor": [40.2], "superfractor": [341, 196.6, 262.5], "plate": [16.2, , 14.7],
};
// Parallels too new for that list borrow the rate of the closest one on it: the same print run, or the same colour.
const LIKE = { "mojo": "base", "purple mojo": "purple", "blue mojo": "blue raywave", "aqua mojo": "blue raywave", "green mojo": "green reptilian", "gold mojo": "gold mini-diamond", "orange mojo": "orange shimmer",
  "black mojo": "black reptilian", "red mojo": "red reptilian", "aqua": "mini-diamond", "yellow x-fractor": "yellow" };
const BY_SERIAL = { 499: "refractor", 250: "purple", 150: "blue", 99: "green", 75: "yellow", 50: "gold", 25: "orange", 10: "black", 5: "red", 1: "superfractor" };
// The price ladder for one player: [name, print run, [Bowman, Bowman Chrome, Bowman Draft] prices] from a base auto's price.
const RUNGS = [["Refractor", "/499", "refractor"], ["Purple", "/250", "purple"], ["Blue", "/150", "blue"], ["Green", "/99", "green"], ["Yellow", "/75", "yellow"], ["Gold", "/50", "gold"], ["Orange", "/25", "orange"], ["Black", "/10", "black"], ["Red", "/5", "red"], ["Superfractor", "1/1", "superfractor"]];
// year: the player's 1st Bowman year, for that year's rates.
export const ladder = (base, year, rates) => RUNGS.map(([name, run, k]) => [name, run, [0, 1, 2].map((i) => { const t = timesFor(k, year, i, rates); return t ? base * t.x : null; })]);
const RELEASE = ["Bowman", "Bowman Chrome", "Bowman Draft"];
// Rates worked out from sold listings (measure below) for one year and release beat the 2025 list. A parallel with too few sales
// that year takes the 2025 rate, moved by how far that year's other parallels sit from theirs. { x, from } or null.
const middle = (L) => { const a = [...L].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const listed = (label, rel) => { const k = LIKE[label] || label, row = TIMES[k]; return k === "base" ? 1 : row ? row[rel] ?? row.filter(Boolean)[0] : null; };
export function timesFor(label, year, rel, rates) {
  if (label === "base") return { x: 1, from: "base" };
  const set = rates?.sets?.[year + "|" + (rel === 2 ? 2 : 0)], own = set?.[label], old = listed(label, rel);
  if (own) return { x: own[0], from: "sales" };
  if (!old) return null;
  const off = Object.entries(set || {}).map(([k, v]) => [v[0], listed(k, rel)]).filter(([, o]) => o).map(([v, o]) => v / o);
  return off.length >= 4 ? { x: Math.round(old * middle(off) * 10) / 10, from: "near" } : { x: old, from: "list" };
}
export function parallelOf(r) {
  const marks = [...r.marks], color = COLORS.find((c) => r.marks.has(c)), finish = marks.find((m) => !COLORS.includes(m));
  if (marks.length > 2) return null;
  const label = color && finish ? color + " " + finish : color || finish || (r.serial ? BY_SERIAL[r.serial] : r.refractor ? "refractor" : "base");
  return label || null;
}
// A 1st Bowman auto: signed, and from the main Bowman, Bowman Chrome or Bowman Draft prospect autographs. Lists and listings
// don't always say "1st", so what rules a card out is being unsigned, another product, or an insert (by name or card number).
const INSERT = / (inserts?|dual|triple|quad|top 100|spotlights?|ascensions?|power chords|crystallized|invicta|electric sluggers|talent pipeline|anime|kanji|roy favorites|hidden finds|buybacks?|under the radar|virtuosic vibrations|etched in glass|franchise futures|draft night|final draft|bowman axis|garbage pail kids|gpk|bowman in action|fall stars|futures game|stat tracker|sights on september|dawn of glory|generation now|peaks of potential|class of \d+|top of the class|modern prospects|rookie of the year) /;
// A CPA or CDA number stands in for the word Bowman only when the card names no other set: Topps Tier One's Crowd Pleaser Autographs are CPA too.
const byCode = (r) => /^(b?cpa|b?cda)/.test(r.code) && !r.products.some((p) => p !== "bowman" && p !== "draft") && !/ (tier one|crowd pleasers?) /.test(r.t);
const isBowman = (r) => / bowmans? /.test(r.t) || byCode(r);
export function firstAuto(r) {
  if (!r.auto || !isBowman(r)) return false;
  if (/ (best|sterling|platinum|inception|university|u) /.test(r.t) || r.marks.has("relic") || INSERT.test(r.t)) return false;
  return !/^[a-z]{3,}/.test(r.code) || /^(b?cpa|b?cda|bspa|ppa|auto)/.test(r.code);
}
// The same for one card, with the year of the player's 1st Bowman auto when the ranker knows it: a later year's auto isn't a 1st.
function isFirst(c, r, ranker) {
  if (!firstAuto(r)) return false;
  const p = ranker?.ready && r.year ? findPlayer(c, ranker) : null;
  return !(p?.b > 0 && +r.year > p.b);
}
// The ranker's players the owner has a 1st Bowman auto of, by id. Base cards, inserts and sold cards don't count, nor does a
// name two players share until the card says which one it is.
export function playersOwned(cards, ranker) {
  const ids = new Set();
  if (ranker?.ready) for (const c of cards) if (!c.soldAt && named(c) && isFirst(c, read(c.title, c.player || ""), ranker)) { const p = findPlayer(c, ranker); if (p?.id) ids.add(p.id); }
  return ids;
}
// { value, base, times, label, p } in dollars, or { why } when the model can't price the card.
export function modelValue(card, ranker) {
  if (!ranker?.ready) return { why: "Your ranker isn't set up yet." };
  const p = findPlayer(card, ranker);
  if (Array.isArray(p)) return { who: p, why: `${p.length} players have this name. Pick which one is on the card to get a model value.` };
  if (!p) return { why: "Your model has no price for this player. It only covers minor-league hitters." };
  const r = card.r || read(card.title, p.n);
  if (!r.auto) return { p, why: "Your model only prices autos." };
  if (!isBowman(r)) return { p, why: "Your model only prices 1st Bowman autos." };
  if (!firstAuto(r) || r.marks.has("variation") || r.marks.has("inscription")) return { p, why: "Your model only prices 1st Bowman Chrome autos." };
  const label = parallelOf(r), rel = / draft /.test(r.t) || /^b?cda/.test(r.code) ? 2 : / bowman chrome /.test(r.t) ? 1 : 0;
  const base = view(p, ranker.list[p.id], ranker.prices[p.id], false).fair;
  const t = label && timesFor(label, r.year || p.b, rel, ranker.rates), like = t?.from === "sales" ? undefined : LIKE[label];
  if (!t) return { p, why: label ? `No going rate for a ${label} against a base auto.` : "Can't tell which parallel this is." };
  const near = t.x;
  return { p, base, times: near, label, like, release: RELEASE[rel], graded: !!r.grade, value: Math.round(base * near * 100) / 100 };
}
// What a raw base 1st Bowman Chrome auto sells for, from a search's sold listings ([{ title, price, date }]): the median of the
// newest five in the last 120 days that can only be that card. null with fewer than two.
export function baseAutoPrice(sales, name, now = Date.now()) {
  const who = spaced(name).trim();
  const L = sales.filter((s) => {
    const day = Date.parse(s.date || ""), t = spaced(s.title);
    if (!(s.price > 0) || (day && now - day > 120 * 864e5) || !t.includes(" " + who + " ") || / (lot|lots|break|reprint|custom|digital|redemption|psa|bgs|sgc|cgc|tag|beckett|graded) /.test(t)) return false;
    const r = read(s.title, name);
    if (!r.auto || r.grade || r.serial || r.refractor || r.marks.size || !isBowman(r)) return false;
    return (r.chrome || /^(b?cpa|b?cda)/.test(r.code)) && !/ (best|sterling|platinum|inception|university|u|paper|retail|mega|insert|topps) /.test(r.t);
  }).sort((a, b) => (Date.parse(b.date || "") || 0) - (Date.parse(a.date || "") || 0)).slice(0, 5);
  if (L.length < 2) return null;
  const p = L.map((s) => s.price).sort((a, b) => a - b), m = p.length >> 1;
  return { price: Math.round((p.length % 2 ? p[m] : (p[m - 1] + p[m]) / 2) * 100) / 100, n: L.length, sales: L };
}
// What each parallel sells for against the same player's base auto, by year and release, from sold listings:
// pools [{ name, sales: [{ title, price, date }] }] -> { "2024|0": { gold: [rate, players, sales] } }, 2 for Bowman Draft and 0 for
// Bowman and Bowman Chrome together, because sellers title both "Bowman Chrome". Each parallel sale is set against
// the middle base sale within 45 days of it, a player counts once per parallel, and a rate needs three players.
const WITHIN = 45 * 864e5;
export function measure(pools) {
  const all = {};
  for (const { name, sales } of pools) {
    const who = spaced(name).trim(), sets = {};
    for (const s of sales) {
      const day = Date.parse(s.date || ""), t = spaced(s.title);
      if (!(s.price > 0) || !day || !t.includes(" " + who + " ") || / (lot|lots|break|reprint|custom|digital|redemption|psa|bgs|sgc|cgc|tag|beckett|graded|you pick|u pick) /.test(t)) continue;
      const r = read(s.title, name);
      if (!r.year || r.grade || !firstAuto(r) || r.marks.has("variation") || r.marks.has("inscription") || !(r.chrome || / draft /.test(r.t) || /^(b?cpa|b?cda)/.test(r.code) || r.serial)) continue;
      const label = parallelOf(r); if (!label) continue;
      const rel = / draft /.test(r.t) || /^b?cda/.test(r.code) ? 2 : 0;
      ((sets[r.year + "|" + rel] ||= {})[label] ||= []).push([day, s.price]);
    }
    for (const [set, by] of Object.entries(sets)) for (const [label, L] of Object.entries(by)) {
      if (label === "base") continue;
      const x = L.map(([day, price]) => { const b = (by.base || []).filter(([d]) => Math.abs(d - day) <= WITHIN).map(([, p]) => p); return b.length >= 2 && middle(b) >= 5 ? price / middle(b) : null; }).filter(Boolean);
      if (x.length) ((all[set] ||= {})[label] ||= []).push([middle(x), x.length]);
    }
  }
  const sets = {};
  for (const [set, by] of Object.entries(all)) for (const [label, L] of Object.entries(by)) if (L.length >= 3)
    (sets[set] ||= {})[label] = [Math.round(middle(L.map(([x]) => x)) * 10) / 10, L.length, L.reduce((n, [, k]) => n + k, 0)];
  return sets;
}
// Ranker answers -> something findPlayer can look names up in.
export function readyRanker(j) {
  if (!j?.setup || !j.stats) return { ready: false, by: new Map() };
  const by = new Map();
  for (const p of j.stats.players) { const k = nameKey(p.n); by.set(k, [...(by.get(k) || []), p]); }
  return { ready: true, by, names: j.stats.players.map((p) => [spaced(p.n), p]), list: j.setup.list, prices: j.prices || {}, rates: j.rates || null, at: j.stats.at };
}
// The player on a card. Several with one name: the one picked for this card, else the one on the rankings list, else all of them.
function findPlayer(card, k) {
  const t = card.player ? "" : inName(card.title), L = (card.player ? k.by.get(nameKey(card.player)) : k.names.filter(([n]) => t.includes(n)).map(([, p]) => p)) || [];
  const pick = L.find((p) => p.id === card.who), listed = L.filter((p) => k.list[p.id]);
  return pick || (L.length < 2 ? L[0] || null : listed.length === 1 ? listed[0] : L);
}

// ---------- which card was that sale? ----------
const STOP = new Set(("the a an and of for with in to rc rookie rookies card cards baseball football basketball hockey mlb nfl nba 1st first prospect prospects auto autos autograph autographs autographed chrome paper refractor refractors base numbered raw mint gem nm near psa bgs sgc cgc tag " +
  "parallel insert ssp sp on hot hobby new series one two edition baseballs city " + COLORS.join(" ") + " " + PRODUCTS.join(" ") + " wave lava shimmer sapphire reptilian speckle sparkle grass hta atomic mojo mini diamond fractor ray raywave xfractor relic patch jersey").split(" "));
const whoIs = (card) => card.player ? spaced(card.player).trim().split(" ") : (spaced(plain(card.title).replace(TEAMS, " ").replace(/\b[a-z]+-[a-z0-9]+\b|#\s?\S+/g, " "))).split(" ").filter((w) => /^[a-z]{2,}$/.test(w) && !STOP.has(w));
// Worked out once a card: every sale and listing is held against every card.
const people = new WeakMap();
const person = (card) => { const k = (card.player || "") + "|" + card.title, was = people.get(card); if (was?.k === k) return was.v; const v = whoIs(card); people.set(card, { k, v }); return v; };
const names = new Map();
const inName = (t) => { let v = names.get(t); if (v == null) { if (names.size > 20000) names.clear(); names.set(t, (v = spaced(t))); } return v; };
const same = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
// "sure": everything both texts say agrees, and neither says something telling the other leaves out. "maybe": right player,
// nothing against it. "": a different card.
export function compare(card, title) {
  const who = person(card), t = inName(title);
  if (!who.length || !who.every((w) => t.includes(" " + w + " "))) return "";
  const a = card.r || read(card.title, card.player || who.join(" ")), b = read(title, card.player || who.join(" "));
  const clash = (k) => a[k] && b[k] && a[k] !== b[k];
  if (clash("year") || clash("serial") || clash("grade") || (clash("code") && /[a-z]/.test(a.code) === /[a-z]/.test(b.code))) return "";
  if (a.auto !== b.auto) return a.auto || a.code ? "" : "maybe";
  const parallel = same(a.marks, b.marks) && (a.marks.size > 0 || (a.refractor === b.refractor && (a.refractor || a.serial === b.serial)));
  const product = same(new Set(a.products), new Set(b.products)) && (a.auto || a.chrome === b.chrome);
  return who.length > 1 && a.year && b.year && a.grade === b.grade && parallel && product ? "sure" : "maybe";
}
// A CollX order can hold several cards: "card one; card two".
export const parts = (sale) => String(sale.title || "").split(/\s*;\s*/).filter(Boolean);
// The card in Sold that already is this sale: typed in by hand, or sold on the owner's list. The day or the price has to fit.
const wasIt = (c, t, s, alone) => c.soldAt && !c.saleKey && (!c.platform || c.platform === s.platform) && compare(c, t) && (Math.abs(c.soldAt - s.soldAt) <= 4 * 864e5 || (alone && c.sale != null && Math.abs(c.sale - s.sale) <= 1 && Math.abs(c.soldAt - s.soldAt) <= 45 * 864e5));
// -> { sure: [{ key, ids }], check: [{ sale, ids }], none: [sale], past: [{ key, ids }] (already in Sold) }. Only sales since a card was added can be sure:
// an older one may have sold before the list was made.
export function matchSales(cards, sales, before = []) {
  const left = new Map(cards.map((c) => [c.id, c.qty])), sure = [], check = [], none = [], past = [], known = new Set();
  for (const c of cards) c.r ||= read(c.title, c.player || person(c).join(" "));
  for (const s of [...sales].sort((a, b) => a.soldAt - b.soldAt)) {
    const linked = s.ebayId && cards.find((c) => c.ebayId === s.ebayId && left.get(c.id) > 0), P = parts(s), ids = [], maybe = []; let all = P.length > 0;
    const was = P.map((t) => { const c = before.find((c) => !known.has(c.id) && wasIt(c, t, s, P.length === 1)); if (c) known.add(c.id); return c; });
    if (was.length && was.every(Boolean)) { past.push({ key: s.key, ids: was.map((c) => c.id) }); continue; }
    for (const c of was) if (c) known.delete(c.id);
    const used = new Map(), free = (c) => left.get(c.id) - (used.get(c.id) || 0) > 0;
    if (linked) ids.push(linked.id);
    else for (const t of P) {
      const open = cards.filter(free).map((c) => [c, compare(c, t)]).filter(([, v]) => v), yes = open.filter(([c, v]) => v === "sure" && !(c.ebayId && s.ebayId)).map(([c]) => c);
      const one = yes.length && new Set(yes.map((c) => spaced(c.title))).size === 1 ? yes.sort((a, b) => (a.boughtAt || a.added) - (b.boughtAt || b.added))[0] : null;
      if (one && s.soldAt >= one.added) { ids.push(one.id); used.set(one.id, (used.get(one.id) || 0) + 1); }
      else { all = false; maybe.push(...(yes.length ? yes : open.map(([c]) => c)).map((c) => c.id)); }
    }
    if (linked || (all && ids.length)) { sure.push({ key: s.key, ids }); for (const id of ids) left.set(id, left.get(id) - 1); }
    else if (ids.length + maybe.length) check.push({ sale: s, ids: [...new Set([...ids, ...maybe])] });
    else none.push(s);
  }
  return { sure, check, none, past };
}
// ---------- where a card is in its life ----------
// A card on eBay right now is listed, whatever was picked. One whose listing ended goes back to where it was.
export const stageOf = (c, onEbay) => c.soldAt ? "sold" : onEbay ? "listed" : c.stage || (c.via === "listing" ? "list" : "keep");
// False while a photographed card has no name, or only a guess. Such a card isn't matched to anything.
export const named = (c) => !!c.title && c.checked !== 0;
// Photographed cards that may be ones already here. -> [{ id, ids, sure }]
export function planPhotos(cards) {
  const P = cards.filter((c) => c.via === "photo" && !c.soldAt && !c.alone && !c.buyKey && !c.src && named(c)), rest = P.length ? cards.filter((c) => c.via !== "photo" && !c.soldAt && named(c)) : [], out = [], used = new Set();
  for (const c of [...P, ...rest]) c.r ||= read(c.title, c.player || person(c).join(" "));
  for (const p of P) {
    const like = rest.filter((c) => !used.has(c.id)).map((c) => [c, spaced(c.title) === spaced(p.title) ? "sure" : compare(c, p.title)]).filter(([c, v]) => v && !apart(colors(c.r), colors(p.r)) && !apart(c.r.products, p.r.products));
    const sure = like.filter(([, v]) => v === "sure"), L = sure.length ? sure : like;
    if (!L.length) continue;
    if (sure.length) used.add(sure[0][0].id);
    out.push({ id: p.id, ids: L.map(([c]) => c.id), sure: !!sure.length });
  }
  return out;
}

// ---------- which tab ----------
// The Bowman tab holds 1st Bowman autos and nothing else; inserts, base cards and every other card are in the main one. A card moved
// by hand stays put, except that a list loaded as Bowman doesn't bring its unsigned cards along.
const tabs = new WeakMap();
export function tabOf(c, ranker) {
  const k = [c.title, c.player, c.tab, c.who, c.src ? 1 : 0].join("|"), was = tabs.get(c);
  if (was && was.k === k && was.ranker === ranker) return was.v;
  const r = read(c.title, c.player || ""), v = c.tab === "main" || (c.tab && (r.auto || !c.src)) ? c.tab : isFirst(c, r, ranker) ? "bowman" : "main";
  tabs.set(c, { k, ranker, v });
  return v;
}

// ---------- purchases ----------
// A single card, something that may be one (a lot, a set, a listing that couldn't be read), or not a card at all.
export function kindOf(b) {
  if (b.platform === "collx") return "card";
  if (b.cat == null) return b.looked < 3 ? "wait" : "maybe";
  if (/singles|individual cards|single cards/i.test(b.cat)) return /\b(lots?|you pick|u pick|pick (your|a)|choose|complete (your )?set|team set)\b/i.test(b.title) ? "maybe" : "card";
  return /trading card|ccg|collectible card/i.test(b.cat) && !/supplies|storage|protect/i.test(b.cat) ? "maybe" : "other";
}
const NEAR = 3.5 * 864e5;
const twin = (card, title, at) => Math.abs((card.boughtAt ?? card.added) - at) <= NEAR ? compare(card, title) : "";
// -> { add: [buy], same: [{ key, id }], ask: [buy], before: [buy], other: [buy], back: [buy] }
//   same: the card is already here (from the list, or typed in).   before: bought before the collection was first loaded, so
//   the owner may have left it out on purpose.   back: refunded after it was added.
export function matchBuys(cards, buys) {
  const out = { add: [], same: [], ask: [], before: [], other: [], back: [] }, used = new Set(), first = cards.reduce((a, c) => c.via === "photo" ? a : Math.min(a, c.added), Infinity);
  for (const c of cards) c.r ||= read(c.title, c.player || person(c).join(" "));
  for (const b of [...buys].sort((a, b) => a.at - b.at)) {
    if (b.dead) { out.back.push(b); continue; }
    const kind = kindOf(b);
    if (kind === "wait") continue;
    if (kind === "other") { out.other.push(b); continue; }
    const like = cards.filter((c) => !c.buyKey && !used.has(c.id)).map((c) => [c, twin(c, b.title, b.at)]).filter(([, v]) => v).sort((x, y) => (y[1] === "sure") - (x[1] === "sure") || Math.abs((x[0].boughtAt ?? x[0].added) - b.at) - Math.abs((y[0].boughtAt ?? y[0].added) - b.at));
    if (like.length) { used.add(like[0][0].id); out.same.push({ key: b.key, id: like[0][0].id }); }
    else out[kind === "maybe" ? "ask" : b.at < first ? "before" : "add"].push(b);
  }
  return out;
}
// The live listing for each card, when it is clear which one it is: Map(card id -> listing).
export function matchListings(cards, listings) {
  const out = new Map(), by = new Map(listings.map((l) => [l.ebayId, l])), taken = new Set();
  for (const c of cards) { c.r ||= read(c.title, c.player || person(c).join(" ")); if (by.has(c.ebayId)) { out.set(c.id, by.get(c.ebayId)); taken.add(c.ebayId); } }
  for (const l of listings) {
    if (taken.has(l.ebayId)) continue;
    const c = cards.find((c) => !out.has(c.id) && !c.ebayId && compare(c, l.title) === "sure");
    if (c) out.set(c.id, l);
  }
  return out;
}

// ---------- what the owner has listed on eBay ----------
// true, false, or null when neither eBay's details nor the title says which sport it is.
export function isBaseball(l) {
  if (l.sport) return /baseball/i.test(l.sport);
  const t = plain(l.title);
  if (/\b(basketball|nba|football|nfl|hockey|nhl|soccer|nascar|racing|ufc|wwe|f1|formula 1|pokemon|golf|tennis|bowman (university|u))\b/.test(t)) return false;
  return /\b(baseball|mlb|bowman)\b/.test(t) || /baseball/i.test(l.cat || "") || t.search(TEAMS) >= 0 ? true : null;
}
const apart = (a, b) => a.length > 0 && b.length > 0 && !a.some((x) => b.includes(x)), colors = (r) => COLORS.filter((c) => r.marks.has(c));
// Listings already read, against the cards here. -> { add: [item], same: [{ item, id }], ask: [{ l, ids }] }
//   ask: it looks like a card that's here but the names differ, or it may not be one card, or it's like one already sold.
export function planListings(cards, listings) {
  const out = { add: [], same: [], ask: [] }, liveNow = new Set(listings.map((l) => l.ebayId)), linked = new Set(cards.map((c) => c.ebayId).filter(Boolean)), used = new Set(), S = listings.filter((l) => l.settled && !l.done && !linked.has(l.ebayId) && l.cat != null);
  for (const c of cards) c.r ||= read(c.title, c.player || person(c).join(" "));
  const open = () => cards.filter((c) => !c.soldAt && !used.has(c.id) && !(c.ebayId && liveNow.has(c.ebayId))), name = (x) => spaced(x).trim(), rest = [];
  const hit = (l, c) => { used.add(c.id); out.same.push({ item: l.ebayId, id: c.id }); };
  for (const l of S) {
    const base = isBaseball(l), kind = kindOf({ ...l, platform: "ebay" });
    if (base === false || kind === "other") continue;
    if (base === null || kind === "maybe") { out.ask.push({ l, ids: [] }); continue; }
    // The same words first: a card relisted after its listing ended.
    const c = open().find((c) => name(c.title) === name(l.title)) || open().find((c) => compare(c, l.title) === "sure");
    if (c) hit(l, c); else rest.push(l);
  }
  for (const l of rest) {
    const r = read(l.title), like = open().filter((c) => compare(c, l.title) && !apart(colors(c.r), colors(r)) && !apart(c.r.products, r.products)).map((c) => c.id);
    const gone = !like.length && cards.some((c) => c.soldAt && (name(c.title) === name(l.title) || compare(c, l.title) === "sure"));
    if (like.length || gone) out.ask.push({ l, ids: like, gone }); else out.add.push(l.ebayId);
  }
  return out;
}
// The price in a sold-price lookup for the card as it is, in cents: raw, or the PSA grade it's in.
export function marketFrom(title, prices) {
  const g = read(title).grade, v = !g ? prices?.raw : { psa10: prices?.psa10, psa9: prices?.psa9, psa8: prices?.psa8 }[g];
  return v == null ? null : Math.round(v * 100);
}

// ---------- the spreadsheet ----------
export const FIELDS = [["title", "Card"], ["player", "Player"], ["year", "Year"], ["set", "Set"], ["parallel", "Parallel"], ["number", "Card number"], ["serial", "Numbered to"], ["grade", "Grade"], ["auto", "Auto (Y or N)"], ["qty", "How many"], ["paid", "What you paid"], ["grading", "Grading cost"], ["bought", "Date bought"], ["value", "Market value"], ["status", "Status"], ["sale", "Sold price"], ["soldAt", "Sold date"], ["note", "Note"]];
const HEADS = {
  title: /^(card|cards|title|description|card (name|title|description)|name|item|item (title|name))$/, player: /^(player|player name|athlete|subject)$/, year: /^(year|season|yr)$/, set: /^(set|set name|product|brand|release|card set)$/,
  parallel: /^(parallel|variation|variant|color|colour|insert|version|parallel ?\/ ?variation|type)$/, number: /^(card ?(#|no\.?|num(ber)?)|#|number|no\.?)$/, serial: /^(serial|serial ?(#|no\.?|number(ed)?)|numbered( to)?|print run|#'?d|\/)$/,
  grade: /^(grade|graded|condition|grade ?\/ ?condition)$/, qty: /^(qty|quantity|count|copies|how many|# owned)$/,
  paid: /^(paid|price paid|what i paid|purchase price|cost|cost basis|total cost|bought for|buy price|purchase cost|price|amount paid|i paid|buy)( ?\(?\$\)?)?$/, bought: /^(date|date (bought|purchased|acquired)|purchase date|bought|acquired|bought on)$/,
  auto: /^(auto|autograph|autographed|signed)$/, grading: /^(grading|grading (cost|fee|fees))$/, status: /^(status|state)$/, sale: /^(sold price|sale price|sold for|sold)$/, soldAt: /^(sold date|date sold|sale date|sold on)$/,
  value: /^(value|market value|current value|est\.? value|estimated value|worth|comp|comps|market price|current price|market)( ?\(?\$\)?)?$/, note: /^(note|notes|comment|comments)$/,
};
const clean = (v) => plain(v).replace(/\s+/g, " ").trim();
export const number = (v) => { const n = parseFloat(String(v ?? "").replace(/[$,\s]/g, "")); return Number.isFinite(n) ? n : null; };
// The heading row and which column is what: { head, cols: { title: 0, paid: 4, ... }, hits }.
export function guess(rows) {
  let best = { head: 0, cols: {}, hits: 0 };
  rows.slice(0, 25).forEach((r, head) => {
    const cols = {};
    for (const [f, re] of Object.entries(HEADS)) { const i = r.findIndex((c, i) => re.test(clean(c)) && !Object.values(cols).includes(i)); if (i >= 0) cols[f] = i; }
    const hits = Object.keys(cols).length;
    if (hits > best.hits) best = { head, cols, hits };
  });
  if (best.cols.title != null && best.cols.player == null && /^name$/.test(clean(rows[best.head][best.cols.title])) && best.cols.set != null) { best.cols.player = best.cols.title; delete best.cols.title; }
  return best;
}
// Excel keeps a date as days since 1899-12-30. Noon Central, so the day never slips.
export function dateOf(v) {
  const s = String(v ?? "").trim(), n = +s;
  if (!s) return null;
  if (n > 20000 && n < 80000) return Date.UTC(1899, 11, 30, 18) + Math.floor(n) * 864e5;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s), u = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(s);
  if (m) return Date.UTC(+m[1], m[2] - 1, +m[3], 18);
  if (u) return Date.UTC(+u[3] < 100 ? 2000 + +u[3] : +u[3], u[1] - 1, +u[2], 18);
  const d = Date.parse(s + " 18:00 UTC"); return Number.isFinite(d) ? d : null;
}
// Rows under the heading -> cards (money in cents, each). `each` false: the paid column is for the whole row.
export function cardsFrom(rows, { head, cols }, each = true) {
  const at = (r, f) => cols[f] == null ? "" : String(r[cols[f]] ?? "").replace(/\s+/g, " ").trim(), out = [];
  for (const r of rows.slice(head + 1)) {
    const g = Object.fromEntries(FIELDS.map(([f]) => [f, at(r, f)]));
    g.year = g.year.replace(/\.0$/, ""); g.number = g.number.replace(/\.0$/, "");
    const serial = g.serial && !/\//.test(g.serial) && number(g.serial) ? "/" + number(g.serial) : g.serial;
    const has = (x) => x && spaced(g.title).includes(spaced(x));
    // Details in their own columns join the card's name, unless the name already says them.
    const extra = [/^(y|yes|true|1|auto)$/i.test(g.auto) ? "Auto" : "", /^(base|none|n\/?a|-)$/i.test(g.parallel) ? "" : g.parallel, g.number && "#" + g.number.replace(/^#/, ""), serial, /^(raw|ungraded|none|n\/?a|nm|near mint|mint)$/i.test(g.grade) ? "" : g.grade];
    const title = (g.title ? [has(g.year) ? "" : g.year, has(g.set) ? "" : g.set, has(g.player) ? "" : g.player, g.title, ...extra.filter((x) => !has(x))] : [g.year, g.set, g.player, ...extra]).filter(Boolean).join(" ").slice(0, 200);
    if (!title || (!g.title && !g.player) || /^(grand )?totals?:?$/i.test(g.title || g.player)) continue;
    const qty = Math.max(1, Math.min(9999, Math.round(number(g.qty)) || 1)), value = number(g.value), sale = number(g.sale), to = (v) => Math.round(v * 100 / (each ? 1 : qty));
    const paid = number(g.paid) == null ? null : to(number(g.paid) + (number(g.grading) || 0));
    const gone = /^sold$/i.test(g.status) || (!g.status && sale != null);
    out.push({ title, player: g.player.slice(0, 80), qty, paid, boughtAt: dateOf(g.bought), value: value == null ? null : Math.round(value * 100), note: g.note.slice(0, 300),
      ...(gone ? { soldAt: dateOf(g.soldAt) || Date.now(), sale: sale == null ? null : Math.round(sale * 100) } : {}) });
  }
  return out;
}
// Loading a newer copy of the same list only brings in what changed. Rows are told apart by card, price and date, so three
// copies of one card stay three. -> { add, sell: [{ id, sale, soldAt }], update: [{ id, value }], link: [{ id, src }], same, sold, gone: [ids] }
//   sell: the list says sold, still here.   sold: sold here, the list doesn't know yet.   gone: here, not in the list.
//   link: a card that came in by itself (bought, listed or sold on eBay or CollX), under the listing's words, and is now in the list under the list's words.
export const rowKey = (c) => spaced(c.title).trim() + "|" + (c.paid ?? "") + "|" + (c.boughtAt ?? "");
export function whatsNew(fresh, cards) {
  const own = new Map(), past = new Map(), add = [], sell = [], update = [], link = []; let same = 0, sold = 0;
  const pile = (m, k) => m.get(k) || m.set(k, []).get(k);
  for (const c of cards) pile(c.soldAt ? past : own, c.src || rowKey(c)).push({ c, n: c.qty });
  const short = new Map(), loose = cards.filter((c) => (c.buyKey || c.via) && !c.src);
  const fits = (f, c) => !c.buyKey && c.via ? (c.soldAt ? f.soldAt && Math.abs(c.soldAt - f.soldAt) <= 4 * 864e5 && compare(f, c.title) : !f.soldAt && compare(f, c.title) === "sure") : f.boughtAt && c.boughtAt && Math.abs(c.boughtAt - f.boughtAt) <= NEAR && compare(f, c.title);
  for (const f of loose.length ? fresh : []) short.set(rowKey(f), (short.get(rowKey(f)) ?? -[own, past].reduce((a, m) => a + (m.get(rowKey(f)) || []).reduce((x, p) => x + p.n, 0), 0)) + f.qty);
  for (const f of loose.length ? fresh : []) {
    const src = rowKey(f), c = short.get(src) > 0 && loose.filter((c) => fits(f, c)).sort((a, b) => Math.abs((a.boughtAt ?? 0) - f.boughtAt) - Math.abs((b.boughtAt ?? 0) - f.boughtAt))[0];
    if (!c) continue;
    loose.splice(loose.indexOf(c), 1); link.push({ id: c.id, src, paid: f.paid, boughtAt: f.boughtAt, value: f.value }); short.set(src, short.get(src) - c.qty);
    const m = c.soldAt ? past : own, was = m.get(rowKey(c)); was.splice(was.findIndex((p) => p.c === c), 1); pile(m, src).push({ c, n: c.qty });
  }
  // Takes up to n copies off a pile, calling hit(card, copies) for each record used.
  const use = (m, k, n, hit) => { for (const x of m.get(k) || []) { const t = Math.min(n, x.n); if (!t) continue; x.n -= t; n -= t; hit(x.c, t); } return n; };
  for (const f of [...fresh.filter((f) => f.soldAt), ...fresh.filter((f) => !f.soldAt)]) {
    const src = rowKey(f); let n = f.qty;
    if (f.soldAt) {
      n = use(past, src, n, (c, t) => { same += t; });
      n = use(own, src, n, (c, t) => sell.push({ id: c.id, qty: t, sale: f.sale, soldAt: f.soldAt }));
    } else {
      n = use(own, src, n, (c, t) => { same += t; if (f.value != null && f.value !== c.value && !c.prices) update.push({ id: c.id, value: f.value }); });
      n = use(past, src, n, (c, t) => { sold += t; });
    }
    if (n) add.push({ ...f, qty: n, src });
  }
  return { add, sell, update, link, same, sold, gone: [...own.values()].flat().filter((x) => x.n === x.c.qty && !((x.c.buyKey || x.c.via) && !x.c.src)).map((x) => x.c.id) };
}
