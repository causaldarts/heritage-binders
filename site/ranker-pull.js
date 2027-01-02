// Pulls hitting stats from MLB's free API in this browser and scores every hitter. Used by /ranker and /collection.
import * as M from "./ranker-math.js?v=173402d7";
import { firstAuto } from "./bowman-firsts.js?v=d962e732";
const REV = 6;                                // goes up when a player's saved numbers change shape
const WAIT = 25_000;                          // a request MLB hasn't answered by then is tried again, not waited on forever
async function mlb(url, quiet) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(WAIT) }); if (r.ok) return await r.json(); if (quiet && r.status === 404) return {}; throw new Error(); }
    catch (e) { if (i === 2) throw new Error("MLB's stats site didn't answer. The last numbers are still here; try again in a few minutes."); await new Promise((f) => setTimeout(f, 800 * (i + 1))); }
  }
}
// names: players to keep even if they pitch or reached the majors. owned: players with a card on /collection, noted so it
// knows when a new name needs a fresh pull.
// step(done, total) is told as each answer arrives.
export async function pull({ setup, prices, owned = [], names = [], step = () => {} }) {
  let done = 0; const TOTAL_WINDOWS = 12, get = async (...a) => { const j = await mlb(...a); step(++done, total); return j; };
  const plan = M.seasonPlan(), S = plan.season, years = plan.weight < 1 ? [S, S - 1, S - 2] : [S, S - 1], seasons = {}, drafts = {}, TS = M.trendSeason(plan); let total = years.length * M.SPORT_IDS.length + 6 + 1 + TOTAL_WINDOWS; let wins = [];
  // Exit velocity is an extra from another site: if it doesn't answer, the pull goes on without it.
  const hits = Promise.all(Object.keys(M.SAVANT).map(async (lv) => { try { const r = await fetch(M.savantUrl(lv, TS), { signal: AbortSignal.timeout(WAIT) }); return r.ok ? M.readSavant(lv, await r.text()) : new Map(); } catch { return new Map(); } }));
  await Promise.all([
    ...years.map(async (y) => { const got = {}; await Promise.all(M.SPORT_IDS.map(async (s) => { got[s] = await get(M.statsUrl(s, y)); })); seasons[y] = M.readSeason(got); }),
    ...[0, 1, 2, 3, 4, 5].map(async (i) => { drafts[S - i] = await get(M.draftUrl(S - i), true); }),
    (async () => { const L = M.windowUrls(TS, await get(M.leaguesUrl(TS))); wins = await Promise.all(L.map(async (w) => { const [last, prev] = await Promise.all([get(w.last), get(w.prev)]); return { rookie: w.rookie, last, prev }; })); })(),
  ]);
  const keep = new Set([...[...Object.keys(setup.list), ...Object.keys(prices)].map(Number), ...names.map(M.nameKey)]), mine = [...new Set(owned.map(M.nameKey))];
  const players = M.rank(setup, seasons, M.readDrafts(drafts), plan, keep, M.readTrends(wins));
  if (players.length < 300) throw new Error("MLB sent back too few players, so nothing was changed. Try again later.");
  // The site saves up to 1.9 MB; if a season ever outgrows that, the lowest prices go first (never anyone in `keep`).
  for (let over = JSON.stringify(players).length - 1_650_000, i = players.length - 1; over > 0 && i > 0; i--) if (!keep.has(players[i].id)) over -= JSON.stringify(players.splice(i, 1)[0]).length;
  // Who was let go (out), and the year of each player's 1st Bowman auto (b).
  const ids = players.map((p) => p.id), lots = []; while (ids.length) lots.push(ids.splice(0, 200));
  total += lots.length;
  const left = new Set((await Promise.all(lots.map(async (l) => (await get(M.peopleUrl(l))).people || []))).flat().filter(M.gone).map((p) => p.id));
  for (const p of players) { if (left.has(p.id)) p.out = 1; const b = firstAuto(p); if (b) p.b = b; }
  const cuts = M.leagueCuts(seasons[S].size > 1500 ? seasons[S] : seasons[S - 1]);
  M.addSavant(players, cuts, await hits);
  return { at: Date.now(), rev: REV, season: S, trends: TS, owned: mine, cuts, players };
}
// Keeps today's ranks and prices, one record a day (a second save the same day replaces it). j: the answer from GET /api/ranker.
export async function recordDay(token, j) {
  if (!j?.setup || !j.stats?.players) return false;
  const r = await fetch("/api/ranker?part=history", { method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(M.dayRecord(j)) });
  return r.ok;
}
// Due for new numbers: saved by an older version of this file, or older than a day in season, a week out of it (players still sign and get released).
export const stale = (stats) => !stats?.cuts || stats.rev !== REV || Date.now() - stats.at > (M.seasonPlan().season === new Date().getUTCFullYear() ? 1 : 7) * 864e5;
