// Pulls hitting stats from MLB's free API in this browser and scores every hitter. Used by /ranker and /collection.
import * as M from "./ranker-math.js";
async function mlb(url, quiet) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); if (quiet && r.status === 404) return {}; throw new Error(); }
    catch (e) { if (i === 2) throw new Error("MLB's stats site didn't answer. The last numbers are still here; try again in a few minutes."); await new Promise((f) => setTimeout(f, 800 * (i + 1))); }
  }
}
// names: players to keep whatever their stats say. owned: players with a card on /collection, kept while they're minor-league hitters.
export async function pull({ setup, prices, owned = [], names = [] }) {
  const plan = M.seasonPlan(), S = plan.season, years = plan.weight < 1 ? [S, S - 1, S - 2] : [S, S - 1], seasons = {}, drafts = {}, TS = M.trendSeason(plan); let wins = [];
  await Promise.all([
    ...years.map(async (y) => { const got = {}; await Promise.all(M.SPORT_IDS.map(async (s) => { got[s] = await mlb(M.statsUrl(s, y)); })); seasons[y] = M.readSeason(got); }),
    ...[0, 1, 2, 3, 4, 5].map(async (i) => { drafts[S - i] = await mlb(M.draftUrl(S - i), true); }),
    (async () => { const L = M.windowUrls(TS, await mlb(M.leaguesUrl(TS))); wins = await Promise.all(L.map(async (w) => { const [last, prev] = await Promise.all([mlb(w.last), mlb(w.prev)]); return { rookie: w.rookie, last, prev }; })); })(),
  ]);
  const keep = new Set([...[...Object.keys(setup.list), ...Object.keys(prices)].map(Number), ...names.map(M.nameKey)]), mine = [...new Set(owned.map(M.nameKey))];
  const all = M.rank(setup.model, seasons, M.readDrafts(drafts), plan, keep, M.readTrends(wins), new Set(mine));
  if (all.length < 300) throw new Error("MLB sent back too few players, so nothing was changed. Try again later.");
  return { at: Date.now(), season: S, trends: TS, owned: mine, players: M.trim(all), all };
}
// In season, numbers older than a day are due for new ones.
export const stale = (stats) => !stats || (Date.now() - stats.at > 864e5 && M.seasonPlan().season === new Date().getUTCFullYear());
