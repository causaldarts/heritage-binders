// Prospect ranker: the math behind /ranker. Runs in the browser (and in tests/ranker.test.js), no keys needed.
// Stats come from MLB's free Stats API. The model and the rankings list are not in this public repo: the owner
// loads them on the page once and they stay in the site's database.
export const API = "https://statsapi.mlb.com/api/v1";
export const LEVELS = ["DSL", "CPX", "A", "A+", "AA", "AAA"];
const SPORTS = { 11: "AAA", 12: "AA", 13: "A+", 14: "A", 16: "CPX" }, DSL = 130;
const LEVEL_AGE = [18, 19.5, 20.5, 21.5, 23, 24.5];
export const LEAGUES = { 117: "International League", 112: "Pacific Coast League", 113: "Eastern League", 109: "Texas League", 111: "Southern League", 116: "South Atlantic League", 118: "Midwest League", 126: "Northwest League", 123: "Florida State League", 122: "Carolina League", 110: "California League", 124: "Florida Complex League", 121: "Arizona Complex League", 130: "Dominican Summer League" };
const ORGS = { 108: "LAA", 109: "ARI", 110: "BAL", 111: "BOS", 112: "CHC", 113: "CIN", 114: "CLE", 115: "COL", 116: "DET", 117: "HOU", 118: "KCR", 119: "LAD", 120: "WSN", 121: "NYM", 133: "OAK", 134: "PIT", 135: "SDP", 136: "SEA", 137: "SFG", 138: "STL", 139: "TBR", 140: "TEX", 141: "TOR", 142: "MIN", 143: "PHI", 144: "ATL", 145: "CHW", 146: "MIA", 147: "NYY", 158: "MIL" };
const COUNTS = ["plateAppearances", "atBats", "hits", "doubles", "triples", "homeRuns", "baseOnBalls", "intentionalWalks", "hitByPitch", "sacFlies", "strikeOuts", "stolenBases", "caughtStealing", "totalBases", "numberOfPitches"];
const ADVANCED = ["swingAndMisses", "totalSwings", "ballsInPlay", "groundOuts", "lineOuts", "flyOuts", "popOuts", "groundHits", "lineHits", "flyHits", "popHits"];

// ---------- buy rating ----------
// 3.0 is a fair price. Every 50% that fair value sits above the price adds a point; 2.0 and 5.0 are the ends.
export function buyScore(fair, price) {
  if (!(fair > 0) || !(price > 0)) return null;
  return Math.round(Math.max(2, Math.min(5, 3 + 2 * (fair / price - 1))) * 10) / 10;
}
export function action(score) {
  if (score == null) return "";
  return score >= 5 ? "Strongest Buy" : score >= 4.5 ? "Strong Buy" : score >= 4 ? "Buy" : score >= 3.5 ? "Lean Buy"
    : score > 3 ? "Slightly Undervalued" : score === 3 ? "Spot On" : score >= 2.5 ? "Slightly Overvalued" : score > 2 ? "Overvalued" : "Very Overvalued";
}

// ---------- names ----------
export const nameKey = (s) => String(s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/\b(jr|sr|ii|iii)\b\.?/g, "").replace(/[^a-z]/g, "");

// ---------- stats ----------
const FIELDS = "stats,type,displayName,splits,stat," + [...COUNTS, ...ADVANCED].join(",") + ",player,id,fullName,birthDate,mlbDebutDate,primaryPosition,abbreviation,league,team,parentOrgId,currentTeam";
export const statsUrl = (sport, season) => `${API}/stats?stats=season,seasonAdvanced&group=hitting&season=${season}&sportIds=${sport}&playerPool=ALL&limit=3000&hydrate=person(currentTeam),team&fields=${FIELDS}`;
export const draftUrl = (year) => `${API}/draft/${year}?fields=drafts,rounds,picks,pickNumber,rank,signingBonus,person,id,fullName,birthDate,primaryPosition,abbreviation,team`;
export const SPORT_IDS = Object.keys(SPORTS).map(Number);

// wOBA-style value of a line and the chances it is spread over.
function woba(d) {
  const ub = d.baseOnBalls - d.intentionalWalks, single = d.hits - d.doubles - d.triples - d.homeRuns;
  return [0.7 * ub + 0.73 * d.hitByPitch + 0.89 * single + 1.27 * d.doubles + 1.62 * d.triples + 2.1 * d.homeRuns, d.atBats + ub + d.sacFlies + d.hitByPitch];
}
// responses: { sportId: API answer } for one season -> Map(player id -> { p, org, t: season line, parts: [{ lg, d }] per level })
export function readSeason(responses) {
  const players = new Map();
  for (const [sport, body] of Object.entries(responses)) {
    const group = (n) => body.stats?.find((g) => g.type?.displayName === n)?.splits || [];
    const leagues = {}, rows = [];
    for (const x of group("season")) {
      const d = {}; for (const k of COUNTS) d[k] = +x.stat[k] || 0;
      const lg = x.league?.id, w = woba(d), g = (leagues[lg] ||= [0, 0]);
      g[0] += w[0]; g[1] += w[1];
      rows.push({ x, d, w, g, lg, lv: lg === DSL ? 0 : LEVELS.indexOf(SPORTS[sport]) });
    }
    for (const { x, d, w, g, lg, lv } of rows) {
      let q = players.get(x.player.id);
      if (!q) players.set(x.player.id, q = { p: x.player, org: "", t: { ...Object.fromEntries(COUNTS.map((k) => [k, 0])), ...Object.fromEntries(ADVANCED.map((k) => [k, 0])), n: 0, wp: 0, lv: 0, ga: 0, hi: 0 }, parts: [] });
      const t = q.t; q.org = ORGS[x.player.currentTeam?.parentOrgId] || ORGS[x.player.currentTeam?.id] || ORGS[x.team?.parentOrgId] || q.org;
      for (const k of COUNTS) t[k] += d[k];
      q.parts.push({ sport, lg, d });
      if (w[1]) { d.wp = 100 + 170 * ((w[0] / w[1]) / (g[0] / g[1]) - 1); t.n += w[1]; t.wp += w[1] * d.wp; t.lv += w[1] * lv; t.ga += w[1] * LEVEL_AGE[lv]; }
      if (d.plateAppearances >= 15) t.hi = Math.max(t.hi, lv);
    }
    for (const x of group("seasonAdvanced")) { const q = players.get(x.player.id), part = q?.parts.find((r) => r.sport === sport); if (q) for (const k of ADVANCED) { const v = +x.stat[k] || 0; q.t[k] += v; if (part) part.d[k] = v; } }
  }
  for (const { t } of players.values()) { const n = t.n || 1; t.wp = t.n ? t.wp / n : 100; t.lv /= n; t.ga = t.n ? t.ga / n : 20; }
  return players;
}
// ---------- a stat against the player's own league ----------
// Every stat the page colors, from one line of counts; `low` ones are better when they're smaller.
const div = (n, d) => d > 0 ? n / d : null;
export const SHADED = {
  avg: (t) => div(t.hits, t.atBats), obp: (t) => div(t.hits + t.baseOnBalls + t.hitByPitch, t.atBats + t.baseOnBalls + t.hitByPitch + t.sacFlies), slg: (t) => div(t.totalBases, t.atBats),
  ops: (t) => SHADED.obp(t) + SHADED.slg(t), iso: (t) => div(t.totalBases - t.hits, t.atBats), hr: (t) => div(t.homeRuns, t.plateAppearances), sb: (t) => div(t.stolenBases, t.plateAppearances),
  k: (t) => div(t.strikeOuts, t.plateAppearances), bb: (t) => div(t.baseOnBalls, t.plateAppearances), sw: (t) => t.swingAndMisses >= 0 ? div(t.swingAndMisses, t.numberOfPitches) : null, hit: (t) => t.wp ?? null,
  babip: (t) => div(t.hits - t.homeRuns, t.atBats - t.strikeOuts - t.homeRuns + t.sacFlies), bbk: (t) => div(t.baseOnBalls, t.strikeOuts), contact: (t) => t.totalSwings ? 1 - t.swingAndMisses / t.totalSwings : null,
  sbp: (t) => t.stolenBases + t.caughtStealing >= 5 ? t.stolenBases / (t.stolenBases + t.caughtStealing) : null,
  ld: (t) => div(t.lineOuts + t.lineHits, t.ballsInPlay), gb: (t) => div(t.groundOuts + t.groundHits, t.ballsInPlay), pop: (t) => div(t.popOuts + t.popHits, t.ballsInPlay),
};
const LOW = new Set(["k", "sw", "gb", "pop"]);
export const LEAGUE_PA = 60;                 // only hitters with this many trips to the plate set a league's range
// One season -> { league id: { stat: 21 cut points, from the league's lowest to its highest } }
export function leagueCuts(players) {
  const by = {}, out = {};
  for (const { p, parts } of players.values()) if (p.primaryPosition?.abbreviation !== "P") for (const { lg, d } of parts) if (d.plateAppearances >= LEAGUE_PA) (by[lg] ||= []).push(d);
  for (const [lg, L] of Object.entries(by)) {
    if (L.length < 20) continue;
    out[lg] = {};
    for (const [k, f] of Object.entries(SHADED)) {
      const v = L.map(f).filter(Number.isFinite).sort((a, b) => a - b);
      if (v.length >= 20) out[lg][k] = Array.from({ length: 21 }, (_, i) => { const x = i / 20 * (v.length - 1), j = Math.floor(x); return +(v[j] + (x - j) * ((v[j + 1] ?? v[j]) - v[j])).toFixed(k === "hit" ? 1 : 4); });
    }
  }
  return out;
}
// 0 (worst in the league) to 100 (best). lg: [[league id, plate appearances], ...]; someone who played in two leagues is
// measured against both, by playing time.
export function standing(cuts, lg, k, v) {
  if (!Number.isFinite(v)) return null;
  let sum = 0, n = 0;
  for (const [id, pa] of lg || []) {
    const c = cuts?.[id]?.[k]; if (!c) continue;
    let lo = 0; while (lo < 20 && c[lo + 1] < v) lo++;            // ties (say, no steals) land in the middle of their run
    let hi = lo; while (hi < 20 && c[hi + 1] <= v) hi++;
    const at = (i) => i >= 20 ? 20 : c[i + 1] > c[i] ? i + Math.max(0, Math.min(1, (v - c[i]) / (c[i + 1] - c[i]))) : i;
    sum += pa * 2.5 * (at(lo) + at(hi)); n += pa;
  }
  return n ? Math.round(LOW.has(k) ? 100 - sum / n : sum / n) : null;
}
// ---------- last 30 days against the 30 before ----------
// Each level has its own calendar, so a window ends today or, once that level is done, on its last day.
const WINDOWS = [{ sport: 11, lg: 117 }, { sport: 12, lg: 109 }, { sport: 13, lg: 116 }, { sport: 14, lg: 123 }, { sport: 16, lg: 121, only: "121,124" }, { sport: 16, lg: 130, only: "130" }];
export const trendSeason = (plan) => plan.weight >= 0.45 ? plan.season : plan.season - 1;      // from mid-May on, this year's
export const leaguesUrl = (season) => `${API}/league?leagueIds=${WINDOWS.map((w) => w.lg).join(",")}&season=${season}&fields=leagues,id,seasonDateInfo,regularSeasonEndDate`;
export function windowUrls(season, leagues, now = Date.now()) {
  const day = (t) => new Date(t).toISOString().slice(0, 10), out = [];
  for (const w of WINDOWS) {
    const last = Date.parse(leagues.leagues?.find((l) => l.id === w.lg)?.seasonDateInfo?.regularSeasonEndDate || `${season}-09-06`), end = Math.min(last, now);
    const url = (from, to) => `${API}/stats?stats=byDateRange&group=hitting&season=${season}&sportIds=${w.sport}${w.only ? "&leagueIds=" + w.only : ""}&playerPool=ALL&limit=3000&startDate=${day(end - from * 864e5)}&endDate=${day(end - to * 864e5)}&fields=stats,splits,stat,${COUNTS.join(",")},player,id`;
    out.push({ rookie: w.sport === 16, last: url(29, 0), prev: url(59, 30) });
  }
  return out;
}
// windows: [{ rookie, last, prev }] with API answers -> Map(player id -> [last, prev]), each line
// [PA, AVG, OBP, SLG, HR, SB, K rate, BB rate]. Rookie-ball weeks count only for players with nothing above it.
export function readTrends(windows) {
  const add = (rookie, part) => {
    const m = new Map();
    for (const w of windows) if (w.rookie === rookie) for (const x of w[part].stats?.[0]?.splits || []) {
      const d = m.get(x.player.id) || Object.fromEntries(COUNTS.map((k) => [k, 0]));
      for (const k of COUNTS) d[k] += +x.stat[k] || 0;
      m.set(x.player.id, d);
    }
    return m;
  };
  const out = new Map(), r3 = (n, d) => +(d ? n / d : 0).toFixed(3);
  const short = (d) => d ? [d.plateAppearances, r3(d.hits, d.atBats), r3(d.hits + d.baseOnBalls + d.hitByPitch, d.atBats + d.baseOnBalls + d.hitByPitch + d.sacFlies), r3(d.totalBases, d.atBats), d.homeRuns, d.stolenBases, r3(d.strikeOuts, d.plateAppearances), r3(d.baseOnBalls, d.plateAppearances)] : null;
  for (const rookie of [true, false]) {
    const last = add(rookie, "last"), prev = add(rookie, "prev");
    for (const id of new Set([...last.keys(), ...prev.keys()])) out.set(id, [short(last.get(id)), short(prev.get(id))]);
  }
  return out;
}
// "up" or "down" when OPS moved by 150 points or more with at least 40 trips to the plate in both windows.
export function trend(tr) {
  if (!tr?.[0] || !tr[1] || tr[0][0] < 40 || tr[1][0] < 40) return null;
  const change = tr[0][2] + tr[0][3] - tr[1][2] - tr[1][3];
  return { change, way: change >= 0.15 ? "up" : change <= -0.15 ? "down" : "" };
}
// [ISO, BABIP, BB/K, contact per swing, swings per pitch, pitches per PA, ground, line, fly, pop-up shares, steal success]
function advanced(t) {
  const r = (n, d) => d > 0 ? +(n / d).toFixed(3) : null, bip = t.ballsInPlay;
  return [r(t.totalBases - t.hits, t.atBats), r(t.hits - t.homeRuns, t.atBats - t.strikeOuts - t.homeRuns + t.sacFlies), r(t.baseOnBalls, t.strikeOuts), t.totalSwings ? +(1 - t.swingAndMisses / t.totalSwings).toFixed(3) : null, r(t.totalSwings, t.numberOfPitches),
    r(t.numberOfPitches, t.plateAppearances), r(t.groundOuts + t.groundHits, bip), r(t.lineOuts + t.lineHits, bip), r(t.flyOuts + t.flyHits, bip), r(t.popOuts + t.popHits, bip), SHADED.sbp(t) == null ? null : +SHADED.sbp(t).toFixed(3)];
}

// bodies: { year: API answer } -> Map(player id -> { y, pick, rank, bonus, p })
export function readDrafts(bodies) {
  const out = new Map();
  for (const y of Object.keys(bodies).sort()) for (const r of bodies[y]?.drafts?.rounds || []) for (const k of r.picks || []) {
    if (k.person) out.set(k.person.id, { y: +y, pick: k.pickNumber || 600, rank: k.rank || 999, bonus: +k.signingBonus || 0, p: k.person, org: ORGS[k.team?.id] || "" });
  }
  return out;
}
export const ageOn = (birth, season) => birth ? (Date.UTC(season, 10, 9) - Date.parse(birth)) / 864e5 / 365.25 : 21;   // age on November 9

// Small samples are pulled toward an average player: a hot 60 PA counts for much less than a hot 400.
function line(f, pre, q, age) {
  const t = q?.t, pa = t?.plateAppearances || 0;
  const pull = (v, mean, k) => pa ? (v * pa + mean * k) / (pa + k) - mean : 0;
  f[pre + "wrc"] = pa ? pull(t.wp, 100, 120) / 20 : 0;
  f[pre + "iso"] = pa ? pull((t.totalBases - t.hits) / Math.max(t.atBats, 1), 0.14, 120) / 0.05 : 0;
  f[pre + "k"] = pa ? pull(t.strikeOuts / pa, 0.235, 80) / 0.05 : 0;
  f[pre + "bb"] = pa ? pull(t.baseOnBalls / pa, 0.11, 100) / 0.03 : 0;
  f[pre + "sw"] = pa ? pull(t.swingAndMisses / Math.max(t.numberOfPitches, 1), 0.115, 80) / 0.03 : 0;
  f[pre + "sb"] = pa ? pull(t.stolenBases / pa, 0.03, 100) / 0.03 : 0;
  f[pre + "gap"] = pa >= 30 ? Math.max(-3, Math.min(4, t.ga + 0.5 - age)) : 0;
  f[pre + "lvl"] = t ? t.lv : 0;
  return pa;
}
export function features(cur, prev, draft, season) {
  const p = (cur || prev || draft).p, age = ageOn(p.birthDate || draft?.p.birthDate, season), f = {};
  const pa = line(f, "", cur, age); line(f, "p", prev, age - 1);
  f.gapw = f.gap * f.wrc; f.pa = Math.min(pa, 450) / 200; f.age = Math.min(age, 26) - 20;
  const pos = p.primaryPosition?.abbreviation || "";
  f.mid = +(pos === "SS" || pos === "CF"); f.c = +(pos === "C");
  const d = draft && draft.y <= season ? draft : null;
  f.dpick = d ? Math.log(150 / Math.min(d.pick, 150)) : 0;
  f.drank = d ? Math.log(150 / Math.min(d.rank, 150)) : 0;
  f.bonus = d ? Math.log10(Math.max(d.bonus, 1e5)) - 5 : 0;
  f.new = d && d.y === season ? f.dpick : 0; f.old = d ? f.dpick * Math.max(0, season - 1 - d.y) : 0; f.nr = d && d.y === season ? f.drank : 0;
  f.intl = +!d; f.intly = d ? 0 : Math.max(0, 20.5 - age);
  return f;
}

// ---------- model ----------
// model: { names, base, trees: [[feature, cut, left, right] | value, ...], a, b, teams }. Returns ln(fair value).
// teams: { NYY: 0.2, ... } is what a player's organization adds. lin: a weight per feature, added to the trees.
export function predict(model, f, org) {
  const x = model.names.map((n) => f[n]);
  let y = model.base;
  if (model.lin) for (let i = 0; i < x.length; i++) y += model.lin[i] * x[i];
  for (const t of model.trees) { let n = t[0]; while (Array.isArray(n)) n = t[x[n[0]] <= n[1] ? n[2] : n[3]]; y += n; }
  return model.a + model.b * y + (model.teams?.[org] || 0);
}

// What each skill does to the price, in percent: the price with it against the price if it were average (or, for the last four,
// if the player had no draft slot, no favored position, no favored team, no place on a prospect ranking).
const HITTING = 0, AGE = 6, RANKS = 10, N = 11;
export const DRIVERS = [["Overall hitting", ["wrc", "pwrc", "gapw"]], ["Power (ISO)", ["iso", "piso"]], ["Walks", ["bb", "pbb"]], ["Strikeouts", ["k", "pk"]], ["Swings and misses", ["sw", "psw"]], ["Steals", ["sb", "psb"]], ["Age for the level", ["gap", "pgap", "gapw"]],
  ["Draft slot and bonus", ["dpick", "drank", "bonus", "new", "old", "nr"]], ["Position", ["mid", "c"]], ["Big-market team", []], ["Prospect rankings", []]];
// Public prospect rankings come with the setup file: { lists: [{ name, date, of, b }], at: { id: [rank on each list, 0 if not on it] } }.
// A player on none of them gets nothing. Higher up counts for more, and b says how much each list counts.
export const rankLift = (ranks, id) => (ranks?.at[id] || []).reduce((n, r, i) => n + (r ? ranks.lists[i].b * Math.log(1.5 * ranks.lists[i].of / r) : 0), 0);
// One more number at the end: hitting and age taken out together, because each player's two overlap (hitting while young).
export function drivers(model, f, org, lift = 0) {
  const v = predict(model, f, org), change = (x) => Math.round((Math.exp(x) - 1) * 1000) / 10, without = (ks) => change(v - predict(model, { ...f, ...Object.fromEntries(ks.map((k) => [k, 0])) }, org));
  return [...DRIVERS.map(([, ks], i) => ks.length ? without(ks) : change(i === RANKS ? lift : model.teams?.[org] || 0)), without([...new Set([...DRIVERS[HITTING][1], ...DRIVERS[AGE][1]])])];
}

// ---------- weights ----------
// A weight per driver, as saved: 1 is the model as trained, 2 makes that skill move a price twice as far, 0 ignores it.
// The page shows them as percentages (shares). The model was trained without the rankings, so theirs starts at 0. One more number at
// the end lifts or lowers every price of a fitted score by the same factor (ln); it has no slider.
export const EVEN = [...Array(RANKS).fill(1), 0, 0], MOST = 12;
// Six weights are from before walks and strikeouts were split, ten from before the rankings.
export const cleanWeights = (w) => {
  if (!Array.isArray(w) || !w.every((x, i) => typeof x === "number" && x >= (i === N ? -1 : 0) && x <= (i === N ? 1 : MOST))) return null;
  const all = w.length === 6 ? [w[0], w[1], w[2], w[2], w[3], w[4], w[5], 1, 1, 1, 0, 0] : w.length === 10 ? [...w, 0, 0] : w;
  return all.length === N + 1 ? all.map((x) => Math.round(x * 1000) / 1000) : null;
};
export const sameWeights = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 0.002);
// The G&G score's weights from the site's answer; the original ones until the owner changes them.
export const ggWeights = (weights) => cleanWeights(weights?.gg) || EVEN;
// Players saved before a change to DRIVERS have no usable numbers until the next pull; weights do nothing to them.
export const weighable = (p) => p?.d?.length === N + 1;
const part = (p, i) => Math.log(Math.max(0.01, 1 + p.d[i] / 100));
// How far each skill moves a price, up or down, on average over these players.
export function reach(players) {
  const L = players.filter((p) => weighable(p) && p.s?.[0] >= 100);
  return L.length ? DRIVERS.map((_, i) => L.reduce((n, p) => n + Math.abs(part(p, i)), 0) / L.length) : null;
}
// Weights -> each skill's percentage of all that movement, adding up to 100.
export function shares(w, r) { const all = r.reduce((n, x, i) => n + x * w[i], 0); return r.map((x, i) => all ? x * w[i] / all * 100 : 0); }
// The most one skill can be set to: 60%, or 10 times its original share for the small ones.
export const topShare = (r, i) => i === RANKS ? 60 : Math.max(1, Math.min(60, Math.round(shares(EVEN, r)[i] * 10)));
// Sets one skill's percentage. The others shrink or grow together to keep the total at 100, so prices overall stay as spread out as
// before.
export function setShare(w, i, pct, r) {
  const was = shares(w, r), rest = 100 - was[i], q = was.map((x, j) => j === i ? pct : rest > 0 ? x * (100 - pct) / rest : (100 - pct) / (N - 1)), all = r.reduce((n, x, j) => n + x * w[j], 0) || r.reduce((n, x) => n + x, 0);
  return [...q.map((x, j) => r[j] ? Math.min(MOST, Math.round(x / 100 * all / r[j] * 1000) / 1000) : w[j]), w[N]];
}
// The model learned from players good enough to be priced, so left alone it never goes under about $7. Below $20 the G&G price falls
// faster, down to $1: $15 becomes $9, $10 becomes $3. Nobody changes places, and $20 and up stays as it was.
const KNEE = Math.log(20), STEEP = 2.8;
const bend = (y) => y >= KNEE ? y : Math.max(0, KNEE - (KNEE - y) * STEEP);
export const weighted = (p, w) => p.out ? Math.min(p.m ?? p.v, 0) : bend(raw(p, w));          // not with a team: a dollar at most, whatever the weights
function raw(p, w) {
  const v = p.m ?? p.v;
  if (!weighable(p) || !w || sameWeights(w, EVEN)) return v;
  const hit = part(p, HITTING), age = part(p, AGE), both = hit + age - part(p, N);
  let y = v + (w[HITTING] - 1) * (hit - both) + (w[AGE] - 1) * (age - both) + (w[HITTING] * w[AGE] - 1) * both + w[RANKS] * part(p, RANKS) + w[N];
  for (let i = 0; i < RANKS; i++) if (i !== HITTING && i !== AGE) y += (w[i] - 1) * part(p, i);
  return y;
}
// What a driver does to the price under these weights, in percent.
export const driven = (p, i, w = EVEN) => { const y = raw(p, w); return Math.round((Math.exp(bend(y) - bend(y - part(p, i) * w[i])) - 1) * 100); };

// ---------- who still has a team ----------
export const peopleUrl = (ids) => `${API}/people?personIds=${ids.join(",")}&hydrate=rosterEntries&fields=people,id,mlbDebutDate,rosterEntries,status,code,statusDate,startDate,isActive,team,parentOrgId`;
const CLUBS = new Set([...Array(14)].map((_, i) => 108 + i).concat([...Array(15)].map((_, i) => 133 + i), 158)), GONE = new Set(["RL", "FA", "RET", "DEC"]);
// Released, a free agent, retired, or only on a team outside MLB's organizations (Mexico, independent ball). Someone with no
// roster history yet, such as a new draft pick, isn't counted as gone. Big leaguers are left alone.
export function gone({ mlbDebutDate, rosterEntries: E = [] }) {
  if (mlbDebutDate || !E.length) return false;
  const on = E.filter((e) => e.isActive);
  if (on.length) return !on.some((e) => CLUBS.has(e.team?.parentOrgId || e.team?.id));
  const at = (e) => (e.statusDate || "") + (e.startDate || "");
  return GONE.has(E.reduce((a, b) => at(b) > at(a) ? b : a).status?.code);
}

// ---------- exit velocity (Baseball Savant) ----------
// Only Triple-A and part of Single-A (the Florida State League) are tracked in the minors. These are shown, never priced.
export const SAVANT = { AAA: "AAA", A: "A" };
export const savantUrl = (lv, y) => `https://baseballsavant.mlb.com/statcast-search-minors/csv?all=true&player_type=batter&minors=true&hfGT=R%7C&hfSea=${y}%7C&hfLevel=${SAVANT[lv]}%7C&group_by=name&min_pitches=0&min_results=0&min_pas=0&sort_col=pitches&sort_order=desc`;
export const HIT = [["ev", "Average exit velocity"], ["hh", "Hard-hit balls (95+ mph)"], ["brl", "Barrels"], ["xw", "Expected wOBA"]];
const BALLS = 25;                            // fewer balls in play say too little
// One level's file -> Map of player id -> [level, balls in play, exit velocity, hard-hit share, barrel share, expected wOBA]
export function readSavant(lv, csv) {
  const [head, ...L] = String(csv).replace(/^\uFEFF/, "").trim().split(/\r?\n/).map((l) => l.split('"').map((t, i) => i % 2 ? t.replace(/,/g, " ") : t).join("").split(","));   // commas inside quotes don't count
  const at = (k) => head.indexOf(k), I = ["player_id", "bip", "launch_speed", "hardhit_percent", "barrels_per_bbe_percent", "xwoba"].map(at), out = new Map();
  if (I.includes(-1)) return out;
  for (const r of L) {
    const [id, n, ev, hh, brl, xw] = I.map((i) => r[i] === "" || r[i] == null ? NaN : +r[i]);
    if (n >= BALLS && [id, ev, hh, brl, xw].every(Number.isFinite)) out.set(id, [lv, n, +ev.toFixed(1), +(hh / 100).toFixed(3), +(brl / 100).toFixed(3), +xw.toFixed(3)]);
  }
  return out;
}
// Adds them to the players, and their level's range to cuts (as league "xAAA" or "xA").
export function addSavant(players, cuts, levels) {
  for (const got of levels) {
    const L = [...got.values()].filter((r) => r[1] >= 50); if (L.length < 20) continue;
    cuts["x" + L[0][0]] = Object.fromEntries(HIT.map(([k], i) => { const v = L.map((r) => r[i + 2]).sort((a, b) => a - b); return [k, Array.from({ length: 21 }, (_, q) => v[Math.round(q / 20 * (v.length - 1))])]; }));
    for (const p of players) if (got.has(p.id)) (p.x ||= []).push(got.get(p.id));
  }
}

// ---------- one player's seasons ----------
export const careerUrl = (id) => `${API}/people/${id}/stats?stats=yearByYear&group=hitting&leagueListId=milb_all&fields=stats,splits,season,stat,plateAppearances,homeRuns,stolenBases,caughtStealing,avg,obp,slg,strikeOuts,baseOnBalls,sport,id,team,league`;
// One line per season and level, newest first. MLB adds a total for each season (sport 21), which is left out; someone traded
// inside a level has a line per team and a total without a team, and the total is the one kept.
export function readCareer(body) {
  const by = new Map();
  for (const x of body.stats?.[0]?.splits || []) {
    const lv = x.sport?.id === 16 && x.league?.id === DSL ? "DSL" : SPORTS[x.sport?.id], s = x.stat, pa = s.plateAppearances;
    if (!lv || !pa) continue;
    const k = x.season + lv, had = by.get(k);
    if (!had || pa > had.pa) by.set(k, { season: +x.season, lv, pa, avg: s.avg, obp: s.obp, slg: s.slg, hr: s.homeRuns, sb: s.stolenBases, cs: s.caughtStealing || 0, k: s.strikeOuts / pa, bb: s.baseOnBalls / pa });
  }
  return [...by.values()].sort((a, b) => b.season - a.season || LEVELS.indexOf(b.lv) - LEVELS.indexOf(a.lv));
}

// ---------- seasons ----------
// Which seasons to read, and how much the running season counts. From April it takes over bit by bit, fully by
// July 10, so three hot games in April don't wipe out last year.
export function seasonPlan(now = Date.now()) {
  const y = new Date(now).getUTCFullYear(), start = Date.UTC(y, 3, 1), weight = Math.max(0, Math.min(1, (now - start) / (100 * 864e5)));
  return weight > 0 ? { season: y, weight } : { season: y - 1, weight: 1 };
}
// seasons: { year: readSeason() }, drafts: readDrafts(). Every minor-league hitter who batted this season, was drafted in it,
// or batted enough last season to matter; big leaguers and pitchers only when they're in `keep` (ids or name keys).
// models: { model, mine }. model lines up with the rankings list and gives `v`; mine is the owner's own and gives `m`.
export function rank({ model, mine, ranks }, seasons, drafts, plan, keep = new Set(), trends = new Map()) {
  const S = plan.season, at = (y) => seasons[y] || new Map(), ids = new Set([...at(S).keys(), ...at(S - 1).keys()]), out = [];
  for (const [id, d] of drafts) if (d.y >= S - 1) ids.add(id);
  for (const id of ids) {
    const c = at(S).get(id), q = at(S - 1).get(id), o = at(S - 2).get(id), d = drafts.get(id), p = (c || q || d).p;
    const age = ageOn(p.birthDate, S), pos = p.primaryPosition?.abbreviation || "";
    const pa = (c?.t.plateAppearances || 0), pa1 = q?.t.plateAppearances || 0;
    if (!keep.has(id) && !keep.has(nameKey(p.fullName)) && (pos === "P" || p.mlbDebutDate || !(pa > 0 || d?.y === S || (pa1 >= 60 && (age < 25.5 || plan.weight < 1))))) continue;
    const show = c || q, t = show?.t, org = show?.org || d?.org || "";
    const now = c || d || plan.weight === 1 ? features(c, q, d, S) : null, last = plan.weight < 1 && (q || d) ? features(q, o, d, S - 1) : null;
    const value = (md) => { const a = now && predict(md, now, org), b = last && predict(md, last, org); return +(b == null ? a ?? 0 : c ? plan.weight * a + (1 - plan.weight) * b : b).toFixed(4); };
    out.push({ id, n: p.fullName, org, pos, age: +age.toFixed(1), v: value(model), ...(mine ? { m: value(mine), d: drivers(mine, last && !(c && plan.weight >= 0.5) ? last : now, org, rankLift(ranks, id)) } : {}),
      dr: d ? [d.y, d.pick] : null, yr: c ? S : q ? S - 1 : null, lv: t?.n ? LEVELS[t.hi] : "", lg: show ? show.parts.filter((r) => r.d.plateAppearances).map((r) => [r.lg, r.d.plateAppearances]) : [],
      s: t?.plateAppearances ? [t.plateAppearances, t.homeRuns, t.stolenBases, +(t.hits / Math.max(t.atBats, 1)).toFixed(3), +((t.hits + t.baseOnBalls + t.hitByPitch) / Math.max(t.atBats + t.baseOnBalls + t.hitByPitch + t.sacFlies, 1)).toFixed(3), +(t.totalBases / Math.max(t.atBats, 1)).toFixed(3),
        +(t.strikeOuts / t.plateAppearances).toFixed(3), +(t.baseOnBalls / t.plateAppearances).toFixed(3), +(t.swingAndMisses / Math.max(t.numberOfPitches, 1)).toFixed(3), Math.round(t.wp), +(t.ga + 0.5 - age).toFixed(1)] : null,
      a: t?.plateAppearances ? advanced(t) : null, tr: trends.get(id) || null });
  }
  return out.sort((a, b) => b.v - a.v);
}
// A name typed a letter or two off: the closest players, best match first.
export function closeNames(players, typed, n = 5) {
  const q = nameKey(typed); if (q.length < 4) return [];
  const far = (a, b) => { let row = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] !== b[j - 1])); row = next; } return row[b.length]; };
  const most = Math.max(1, Math.floor(q.length / 4));
  return players.map((p) => { const k = nameKey(p.n), last = nameKey(p.n.split(" ").slice(1).join(" ")); return [p, Math.min(far(q, k), last.length > 3 ? far(q, last) : 99)]; })
    .filter(([, x]) => x <= most).sort((a, b) => a[1] - b[1]).slice(0, n).map(([p]) => p);
}

// ---------- rankings list ----------
// rows: [{ rank, name, team, age, price, fair }]. Each listed player keeps `adj`, the gap between the list's fair value
// and the stats model's on the day it was loaded. Adding it back makes ratings equal the list now and lets them move
// when the stats do.
export function matchList(rows, players) {
  const by = new Map(); for (const p of players) { const k = nameKey(p.n); by.has(k) ? by.get(k).push(p) : by.set(k, [p]); }
  const list = {}, missing = [];
  for (const r of rows) {
    const near = (by.get(nameKey(r.name)) || []).filter((p) => !(r.age > 0) || Math.abs(p.age - r.age) < 1.6).sort((a, b) => Math.abs(a.age - r.age) - Math.abs(b.age - r.age));
    if (!near.length) { missing.push(r.name); continue; }
    list[near[0].id] = { r: r.rank, f: r.fair, p: r.price || null, adj: +(Math.log(r.fair) - near[0].v).toFixed(4) };
  }
  return { list, missing };
}
// First sheet of the rankings workbook, as rows of cells -> list rows. Finds columns by their headings.
export function listRows(cells) {
  const clean = (v) => String(v ?? "").trim().toLowerCase(), h = cells.findIndex((r) => r.some((c) => clean(c) === "player") && r.some((c) => clean(c) === "expected"));
  if (h < 0) return [];
  const col = (...names) => cells[h].findIndex((c) => names.includes(clean(c)));
  const C = { rank: col("rank"), name: col("player"), team: col("team"), age: col("age"), price: col("price", "auto price"), fair: col("expected") };
  const num = (v) => { const n = parseFloat(String(v ?? "").replace(/[$,]/g, "")); return Number.isFinite(n) ? n : null; };
  return cells.slice(h + 1).map((r) => ({ rank: num(r[C.rank]), name: String(r[C.name] ?? "").trim(), team: r[C.team], age: num(r[C.age]), price: num(r[C.price]), fair: num(r[C.fair]) })).filter((r) => r.name && r.fair > 0);
}

// ---------- one player's numbers on the page ----------
// mine: false for the rankings list's model; true, or a set of weights, for the owner's own.
export function view(p, entry, myPrice, mine) {
  const fair = Math.exp(mine ? weighted(p, Array.isArray(mine) ? mine : null) : p.out ? Math.min(p.v, 0) : p.v + (entry ? entry.adj : 0)), price = myPrice?.p || entry?.p || null, score = buyScore(fair, price);
  return { fair, price, mine: !!myPrice?.p, score, action: action(score) };
}

// ---------- history ----------
// One day's record. j: the site's answer ({ setup, stats, prices, weights }).
// rows: { player id: [G&G rank, G&G price, list-model price, market price or 0] }. calls: [[id, "gg" | "list", score, price, expected]]
// for everyone rated a Strong Buy or better that day.
export const STRONG = 4.5;
export function dayRecord({ setup, stats, prices = {}, weights }) {
  const w = ggWeights(weights), rows = {}, calls = [], r1 = (x) => Math.round(x * 10) / 10;
  const L = stats.players.map((p) => ({ p, a: view(p, setup.list[p.id], prices[p.id], w), b: view(p, setup.list[p.id], prices[p.id], false) })).sort((x, y) => y.a.fair - x.a.fair);
  L.forEach(({ p, a, b }, i) => {
    rows[p.id] = [i + 1, r1(a.fair), r1(b.fair), a.price || 0];
    for (const [m, v] of [["gg", a], ["list", b]]) if (v.score >= STRONG) calls.push([p.id, m, v.score, v.price, r1(v.fair)]);
  });
  return { rows, calls };
}
// calls: [{ id, model, at, price }], prices now. Only players with a newer price count.
export function trackRecord(calls, prices, model) {
  const first = new Map(); for (const c of [...calls].sort((a, b) => a.at - b.at)) if (c.model === model && !first.has(c.id)) first.set(c.id, c);
  const all = [...first.values()], done = all.filter((c) => prices[c.id]?.at > c.at && prices[c.id].p > 0).map((c) => ({ ...c, now: prices[c.id].p, change: prices[c.id].p / c.price - 1 })).sort((a, b) => b.change - a.change);
  return { calls: all.length, done, rose: done.filter((c) => c.change > 0).length, average: done.length ? done.reduce((s, c) => s + c.change, 0) / done.length : null };
}
// The most a watched player should cost: the owner's own number, or the price where the rating turns into a Buy (4.0).
export const buyUnder = (fair, target) => target > 0 ? target : fair / 1.5;
