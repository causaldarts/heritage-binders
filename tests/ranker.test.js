import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { onRequest } from "../functions/api/ranker.js";
import { guestDb, makeGuestToken, makeToken } from "../functions/_lib/auth.js";
import * as M from "../site/ranker-math.js";
import { firstAuto } from "../site/bowman-firsts.js";

const model = { names: ["wrc", "dpick"], base: 1, a: 1, b: 1, trees: [[[0, 0.5, 1, 2], -0.5, 1], [[1, 2, 1, 2], 0, 2]] };
async function call(e, method, path, body, token) {
  const r = await onRequest({ env: e, request: new Request("https://x/api/ranker" + path, { method, headers: { authorization: "Bearer " + (token ?? (await makeToken(e))) }, body: body && JSON.stringify(body) }) });
  return { status: r.status, ...(await r.json()) };
}

test("ratings follow fair value against price", () => {
  const r = (f, p) => { const s = M.buyScore(f, p); return [s, M.action(s)]; };
  assert.deepEqual(r(150, 100), [4, "Buy"]);
  assert.deepEqual(r(100, 100), [3, "Spot On"]);
  assert.deepEqual(r(1000, 100), [5, "Strongest Buy"]);
  assert.deepEqual(r(10, 100), [2, "Very Overvalued"]);
  assert.deepEqual(r(80, 100), [2.6, "Slightly Overvalued"]);
  assert.equal(M.buyScore(100, null), null); assert.equal(M.action(null), "");
});

test("the running season takes over from April to July", () => {
  assert.deepEqual(M.seasonPlan(Date.UTC(2027, 0, 1)), { season: 2026, weight: 1 });
  const may = M.seasonPlan(Date.UTC(2027, 4, 21)); assert.equal(may.season, 2027); assert.equal(may.weight, 0.5);
  assert.deepEqual(M.seasonPlan(Date.UTC(2027, 8, 1)), { season: 2027, weight: 1 });
});

const person = (id, name, extra) => ({ id, fullName: name, birthDate: "2006-11-09", primaryPosition: { abbreviation: "SS" }, ...extra });
const split = (player, stat) => ({ player, league: { id: 123 }, team: { parentOrgId: 158 }, stat });
const bat = (pa, hits, hr) => ({ plateAppearances: pa, atBats: pa - 40, hits, doubles: 10, triples: 2, homeRuns: hr, baseOnBalls: 40, strikeOuts: 60, stolenBases: 20, totalBases: hits + 14 + 3 * hr, numberOfPitches: 1000 });
const body = { stats: [{ type: { displayName: "season" }, splits: [split(person(1, "José Star"), bat(400, 130, 25)), split(person(2, "Joe Average"), bat(400, 80, 3)), split(person(3, "Big Leaguer", { mlbDebutDate: "2026-05-01" }), bat(400, 90, 9)), split(person(4, "Few Chances"), bat(45, 2, 0))] },
  { type: { displayName: "seasonAdvanced" }, splits: [split(person(1, "José Star"), { swingAndMisses: 80 })] }] };
const draft = { drafts: { rounds: [{ picks: [{ pickNumber: 3, rank: 2, signingBonus: "8000000", person: person(5, "New Draftee"), team: { id: 109 } }, { pickNumber: 200, person: person(6, "Late Pick") }] }] } };

test("scores a season, keeps every minor-league hitter, and big leaguers only when asked", () => {
  const seasons = { 2026: M.readSeason({ 14: body }) }, drafts = M.readDrafts({ 2026: draft }), plan = { season: 2026, weight: 1 };
  const L = M.rank({ model }, seasons, drafts, plan);
  assert.deepEqual(L.map((p) => p.n).sort(), ["Few Chances", "Joe Average", "José Star", "Late Pick", "New Draftee"]);
  const star = L.find((p) => p.id === 1);
  assert.equal(star.lv, "A"); assert.equal(star.org, "MIL"); assert.equal(star.age, 20); assert.equal(star.s[8], 0.08); assert.equal(star.v, 3);
  assert.equal(L.find((p) => p.id === 5).org, "ARI");
  assert.ok(M.rank({ model }, seasons, drafts, plan, new Set([3, "fewchances"])).some((p) => p.id === 3));
  assert.equal(M.rank({ model }, seasons, drafts, plan, new Set([3, "fewchances"])).length, 6);
});

test("early in a season last year's line still counts", () => {
  const seasons = { 2026: M.readSeason({ 14: body }), 2027: new Map() }, L = M.rank({ model }, seasons, new Map(), { season: 2027, weight: 0.05 });
  assert.equal(L[0].n, "José Star"); assert.equal(L[0].yr, 2026); assert.equal(L[0].v, 3);
});

test("a loaded list sets fair value, and stats move it afterwards", () => {
  const rows = M.listRows([["Title"], ["Rank", "Player", "Team", "Age", "Price", "Expected"], [1, "Jose Star Jr.", "MIL", 20, "$100", 150], [2, "Nobody Known", "X", 20, "-", 90], [3, "Jose Star", "MIL", 27, 10, 20]]);
  assert.equal(rows.length, 3); assert.equal(rows[1].price, null);
  const p = { id: 1, n: "José Star", age: 20, v: 4 }, { list, missing } = M.matchList(rows, [p]);
  assert.deepEqual(missing, ["Nobody Known", "Jose Star"]);
  const v = M.view(p, list[1]); assert.equal(Math.round(v.fair), 150); assert.equal(v.score, 4); assert.equal(v.action, "Buy");
  assert.ok(Math.abs(M.view({ ...p, v: 4.1 }, list[1]).fair - 150 * Math.exp(0.1)) < 0.05);
  assert.equal(Math.round(M.view(p, list[1], null, true).fair), 55); assert.equal(Math.round(M.view({ ...p, m: Math.log(70) }, list[1], null, true).fair), 70);
  assert.equal(M.view(p, list[1], { p: 300 }).score, 2);
});

test("the site keeps the setup, the stats and the owner's prices, for the owner only", async () => {
  const e = { ADMIN_PASSWORD: "pw", DB: d1() };
  for (const m of ["GET", "PUT", "POST"]) assert.equal((await call(e, m, "", m === "GET" ? undefined : {}, "nope")).status, 401);
  assert.deepEqual(await call(e, "GET", ""), { status: 200, role: "owner", setup: null, stats: null, rates: null, prices: {}, owned: [], weights: null, watch: {}, last: null });
  assert.equal((await call(e, "PUT", "?part=setup", { model })).status, 400);
  assert.equal((await call(e, "PUT", "?part=other", {})).status, 400);
  assert.equal((await call(e, "PUT", "?part=setup", { model, list: { 1: { f: 150 } } })).ok, true);
  assert.equal((await call(e, "PUT", "?part=stats", { at: 5, season: 2026, players: [{ id: 1 }] })).ok, true);
  assert.equal((await call(e, "POST", "", { id: 1, price: 41.256 })).price.p, 41.26);
  for (const b of [{ id: 1, price: 0 }, { id: 1, price: "x" }, { id: "1", price: 5 }]) assert.equal((await call(e, "POST", "", b)).status, 400);
  let got = await call(e, "GET", ""); assert.equal(got.prices[1].p, 41.26); assert.equal(got.setup.list[1].f, 150); assert.equal(got.stats.season, 2026);
  await call(e, "POST", "", { id: 1, price: null }); got = await call(e, "GET", ""); assert.deepEqual(got.prices, {});
});

test("30-day windows end today or on a level's last day", () => {
  assert.equal(M.trendSeason({ season: 2026, weight: 1 }), 2026); assert.equal(M.trendSeason({ season: 2027, weight: 0.2 }), 2026);
  const leagues = { leagues: [{ id: 123, seasonDateInfo: { regularSeasonEndDate: "2026-09-06" } }, { id: 121, seasonDateInfo: { regularSeasonEndDate: "2026-07-23" } }] };
  const at = (now) => M.windowUrls(2026, leagues, now).map((w) => [w.last, w.prev].map((u) => /startDate=(.*?)&endDate=(.*?)&/.exec(u).slice(1).join(" ")));
  assert.deepEqual(at(Date.UTC(2027, 0, 1))[3], ["2026-08-08 2026-09-06", "2026-07-09 2026-08-07"]);
  assert.equal(at(Date.UTC(2026, 7, 1, 12))[3][0], "2026-07-03 2026-08-01"); assert.equal(at(Date.UTC(2026, 7, 1, 12))[4][0], "2026-06-24 2026-07-23");
});

test("trends add up levels, skip rookie ball once a player is above it, and need enough trips to the plate", () => {
  const w = (rookie, last, prev) => ({ rookie, last: { stats: [{ splits: last }] }, prev: { stats: [{ splits: prev }] } });
  const s = (id, pa, hits, hr) => ({ player: { id }, stat: { plateAppearances: pa, atBats: pa, hits, totalBases: hits + 3 * hr, homeRuns: hr, strikeOuts: pa / 4 } });
  const T = M.readTrends([w(true, [s(1, 50, 50, 50), s(2, 60, 12, 0)], [s(2, 60, 24, 3)]), w(false, [s(1, 50, 20, 4)], [s(1, 30, 6, 0)]), w(false, [], [s(1, 30, 6, 0)])]);
  assert.deepEqual(T.get(1), [[50, 0.4, 0.4, 0.64, 4, 0, 0.25, 0], [60, 0.2, 0.2, 0.2, 0, 0, 0.25, 0]]);
  assert.equal(M.trend(T.get(1)).way, "up"); assert.equal(M.trend(T.get(2)).way, "down");
  assert.equal(M.trend([[39, 1, 1, 1], [90, 0, 0, 0]]), null); assert.equal(M.trend([T.get(1)[0], null]), null); assert.equal(M.trend(null), null);
});

test("big-market teams add to the expected price, and advanced stats come along", () => {
  const seasons = { 2026: M.readSeason({ 14: body }) }, plan = { season: 2026, weight: 1 };
  const plain = M.rank({ model }, seasons, new Map(), plan)[0], up = M.rank({ model: { ...model, teams: { MIL: 0.25 } } }, seasons, new Map(), plan, new Set(), new Map([[1, [null, null]]]))[0];
  assert.equal(+(up.v - plain.v).toFixed(4), 0.25);
  assert.deepEqual(plain.a.slice(0, 3), [0.247, 0.382, 0.667]); assert.equal(plain.a[3], null); assert.equal(plain.tr, null); assert.deepEqual(up.tr, [null, null]);
});

test("the owner's own model prices next to the list's, and shows what each skill adds", () => {
  const seasons = { 2026: M.readSeason({ 14: body }) }, mine = { ...model, names: ["iso", "sb"], trees: [], lin: [0.2, 0.1], a: 2, base: 0 };
  const L = M.rank({ model, mine }, seasons, new Map(), { season: 2026, weight: 1 }), star = L.find((p) => p.id === 1), avg = L.find((p) => p.id === 2);
  assert.ok(star.m > avg.m); assert.ok(star.d[1] > 0 && avg.d[1] < 0, "power up for the slugger, down for the other"); assert.equal(star.d[4], avg.d[4]); assert.equal(star.d[3], 0);
  assert.equal(M.rank({ model }, seasons, new Map(), { season: 2026, weight: 1 })[0].m, undefined);
});

test("a stat is placed inside the player's own league", () => {
  const line = (id, lg, hits, so, sb) => ({ player: person(id, "P" + id), league: { id: lg }, team: { parentOrgId: 158 }, stat: { plateAppearances: 100, atBats: 100, hits, totalBases: hits, strikeOuts: so, stolenBases: sb } });
  const A = [...Array(41)].map((_, i) => line(100 + i, 123, 10 + i, 10 + i, i < 20 ? 0 : i)), B = [...Array(41)].map((_, i) => line(200 + i, 122, 30 + i, 10, 1));
  const P = M.readSeason({ 14: { stats: [{ type: { displayName: "season" }, splits: [...A, ...B, line(300, 110, 20, 5, 1)] }] } }), cuts = M.leagueCuts(P);
  assert.deepEqual(Object.keys(cuts), ["122", "123"]);                       // one hitter doesn't make a league
  const at = (lg, k, v) => M.standing(cuts, lg, k, v);
  assert.equal(at([[123, 100]], "avg", 0.3), 50); assert.equal(at([[122, 100]], "avg", 0.3), 0); assert.equal(at([[123, 100]], "avg", 0.9), 100);
  assert.equal(at([[123, 100], [122, 100]], "avg", 0.3), 25);               // two leagues, by playing time
  assert.equal(at([[123, 100]], "k", 0.1), 100); assert.equal(at([[123, 100]], "k", 0.5), 0);   // fewer strikeouts is better
  assert.ok(at([[123, 100]], "sb", 0) > 15 && at([[123, 100]], "sb", 0) < 35); assert.equal(at([[122, 100]], "sb", 0.01), 50);   // ties sit in the middle
  assert.equal(at([[110, 100]], "avg", 0.3), null); assert.equal(at([[123, 100]], "avg", null), null);
});

test("a misspelled name finds the closest players", () => {
  const P = ["Anibal Salas", "Ana Solo", "Dean Curley", "José Ramírez"].map((n, id) => ({ id, n }));
  assert.deepEqual(M.closeNames(P, "anibal solis").map((p) => p.n), ["Anibal Salas"]);
  assert.deepEqual(M.closeNames(P, "Curly").map((p) => p.n), ["Dean Curley"]); assert.deepEqual(M.closeNames(P, "zz"), []);
});

test("friends and guests see the G&G score only, and can change nothing", async () => {
  const e = { ADMIN_PASSWORD: "pw", DB: d1() }, g = { id: "guest123", login: "ABCD2345" };
  await (await guestDb(e)).prepare("INSERT INTO aw_guests (id, name, login, created) VALUES (?, 'G', ?, 1)").bind(g.id, g.login).run();
  const t = await makeGuestToken(e, g), as = (m, path, body) => call(e, m, path, body, t);
  await call(e, "PUT", "?part=setup", { model, list: { 1: { f: 150, p: 99 } }, listBy: "Someone" });
  await call(e, "PUT", "?part=stats", { at: 5, season: 2026, players: [{ id: 1, v: 9, m: 1 }, { id: 2, v: 3, m: 4 }] });
  await call(e, "PUT", "?part=weights", { gg: W({ 1: 2 }), versions: [{ name: "Secret", w: W({ 6: 0 }) }] });
  await call(e, "PUT", "?part=history", { rows: { 1: [1, 20, 77, 99] }, calls: [[1, "list", 5, 99, 300]] });
  await call(e, "POST", "", { id: 2, price: 30 }); await call(e, "POST", "", { id: 1, watch: true, target: 12 });
  const got = await as("GET", "");
  assert.deepEqual(got.stats.players, [{ id: 2, m: 4 }, { id: 1, m: 1 }]); assert.equal(got.prices[2].p, 30); assert.deepEqual(got.weights, { gg: W({ 1: 2 }), versions: [] });
  const seen = JSON.stringify(got, (k, v) => k === "at" ? 0 : v);                 // a time can hold any digits
  for (const word of ["Someone", "Secret", "150", "99", "target"]) assert.ok(!seen.includes(word), word);
  assert.deepEqual((await as("GET", "?part=history&id=1")).days.map((d) => d.slice(1)), [[1, 20]]);
  assert.equal((await as("GET", "?part=calls")).status, 403);
  // /movers: ranks only, never what the model says a player is worth.
  for (const [ago, r] of [[8, [9, 50, 60, 70]], [0, [3, 80, 90, 95]]]) await e.DB.prepare("INSERT OR REPLACE INTO ranker_history (day, v) VALUES (?, ?)").bind(new Date(Date.now() - ago * 864e5).toISOString().slice(0, 10), JSON.stringify({ 77: r })).run();
  const mv = await as("GET", "?part=moves");
  assert.deepEqual([mv.up, mv.down], [[{ id: 77, rank: 3, was: 9 }], []]);
  for (const b of [{ id: 1, price: 5 }, { look: "Some Body" }, { id: 1, watch: true }]) assert.equal((await as("POST", "", b)).status, 403);
  assert.equal((await as("PUT", "?part=weights", { gg: M.EVEN, versions: [] })).status, 403);
  const rates = { at: 5, sets: { "2024|0": { gold: [8, 3, 9] } } };
  assert.equal((await as("PUT", "?part=rates", rates)).status, 403);
  for (const sets of [{}, { x: { gold: [8, 3, 9] } }, { "2024|0": { gold: [0, 3, 9] } }, { "2024|0": { gold: 8 } }]) assert.equal((await call(e, "PUT", "?part=rates", { at: 5, sets })).status, 400);
  await call(e, "PUT", "?part=rates", rates);
  assert.deepEqual((await as("GET", "")).rates, rates); assert.deepEqual((await call(e, "GET", "")).rates, rates);
});

test("weights, watched players, sold prices and the track record are kept", async () => {
  const e = { ADMIN_PASSWORD: "pw", DB: d1() };
  for (const gg of [[1, 1, 1], W({ 5: 99 }), "x"]) assert.equal((await call(e, "PUT", "?part=weights", { gg, versions: [] })).status, 400);
  await call(e, "POST", "", { id: 1, sold: { price: 20, n: 4 } }); await call(e, "POST", "", { id: 1, price: 25 });
  assert.equal((await call(e, "GET", "")).prices[1].p, 25, "typed wins"); assert.equal((await call(e, "POST", "", { id: 1, price: null })).price.p, 20);
  await call(e, "POST", "", { id: 1, watch: true, target: 15 }); await call(e, "POST", "", { seen: { 1: 1 } });
  assert.deepEqual((await call(e, "GET", "")).watch, { 1: { target: 15, buy: 1 } });
  await call(e, "PUT", "?part=history", { rows: { 1: [1, 50, 50, 20] }, calls: [[1, "gg", 5, 20, 50]] });
  const { calls } = await call(e, "GET", "?part=calls"); assert.equal(calls.length, 1); assert.equal(calls[0].fair, 50);
  const r = M.trackRecord(calls, { 1: { p: 30, at: Date.now() + 1e6 } }, "gg"); assert.equal(r.rose, 1); assert.equal(+r.average.toFixed(2), 0.5);
});

// The original weights but these; and what eleven skills (then hitting and age together) add to one player.
const W = (o) => M.EVEN.map((x, i) => o[i] ?? x), D = [50, 20, 0, 0, 0, 10, 100, 30, 5, 25, 40, 200];
test("weights show as percentages that add up to 100, and setting one moves the rest together", () => {
  const P = [{ d: D, s: [400] }, { d: [-20, 10, 5, 8, -5, 0, -30, 0, 0, 0, 0, -44], s: [300] }, { d: D.map(() => 900), s: [20] }], r = M.reach(P), q = M.shares(M.EVEN, r), sum = (L) => L.reduce((a, b) => a + b, 0);
  assert.equal(Math.round(sum(q)), 100);
  const w = M.setShare(M.EVEN, 1, q[1] + 10, r), q2 = M.shares(w, r);
  assert.ok(Math.abs(sum(q2) - 100) < 1e-9); assert.ok(Math.abs(q2[1] - q[1] - 10) < 0.05); assert.ok(Math.abs(q2[0] / q2[6] - q[0] / q[6]) < 0.01, "the rest keep their proportions");
  assert.ok(M.sameWeights(M.setShare(w, 1, q[1], r), M.EVEN), "putting it back gives the original");
  assert.equal(M.setShare(M.EVEN, 1, 0, r)[1], 0); assert.equal(q[10], 0, "rankings start at 0%"); assert.equal(Math.round(M.shares(M.setShare(M.EVEN, 10, 20, r), r)[10]), 20);
  assert.deepEqual(M.cleanWeights([1, 2, 1.5, 1, 1, 0]), [1, 2, 1.5, 1.5, 1, 1, 0, 1, 1, 1, 0, 0], "six older weights carry over"); assert.equal(M.cleanWeights([1, 1]), null);
});
test("prospect rankings lift ranked players only, and only in a score that counts them", () => {
  const ranks = { lists: [{ name: "A", of: 100, b: 0.2 }, { name: "B", of: 150, b: 0.1 }], at: { 1: [1, 2], 2: [90, 0] } };
  assert.ok(M.rankLift(ranks, 1) > M.rankLift(ranks, 2)); assert.ok(M.rankLift(ranks, 2) > 0); assert.equal(M.rankLift(ranks, 3), 0); assert.equal(M.rankLift(null, 1), 0);
  const p = { id: 1, m: 5, d: D };
  assert.equal(M.weighted(p, M.EVEN), 5); assert.ok(Math.abs(M.weighted(p, W({ 10: 1 })) - 5 - Math.log(1.4)) < 1e-9); assert.ok(Math.abs(M.weighted(p, W({ 11: 0.1 })) - 5.1) < 1e-9);
});
test("weights scale what a skill adds, and even weights change nothing", () => {
  const p = { id: 1, m: 5, d: D };
  assert.equal(M.weighted(p, M.EVEN), 5); assert.ok(M.weighted(p, W({ 1: 2 })) > 5); assert.ok(M.weighted(p, W({ 6: 0 })) < 5);
  assert.equal(M.driven(p, 1, W({ 1: 2 })), 44); assert.equal(M.driven(p, 1, W({ 1: 0 })), 0);
  assert.equal(M.weighted({ id: 2, m: 5, d: [50, 20, 0, 0, 10, 100, 200] }, W({ 1: 2 })), 5, "saved before the skills were split: weights wait for the next pull");
});

test("a career line has one row per season and level", () => {
  const x = (season, id, pa, lg) => ({ season, sport: { id }, league: { id: lg }, stat: { plateAppearances: pa, homeRuns: 1, stolenBases: 2, caughtStealing: 1, strikeOuts: pa / 4, baseOnBalls: pa / 10, avg: ".250" } });
  const L = M.readCareer({ stats: [{ splits: [x("2025", 14, 100), x("2026", 13, 40), x("2026", 13, 60), x("2026", 13, 100), x("2026", 12, 50), x("2026", 21, 150)] }] });
  assert.deepEqual(L.map((r) => [r.season, r.lv, r.pa]), [[2026, "AA", 50], [2026, "A+", 100], [2025, "A", 100]]);
});

test("exit velocity is read from Baseball Savant's file and placed inside its level", () => {
  const row = (id, n, ev) => `${n},${id},"Last, First ${id}",${ev},40,10,0.35`;
  const csv = "\uFEFF" + ['"bip","player_id","player_name","launch_speed","hardhit_percent","barrels_per_bbe_percent","xwoba"', ...[...Array(21)].map((_, i) => row(i + 1, 60, 80 + i)), row(50, 24, 99), row(51, 30, "")].join("\n");
  const got = M.readSavant("A", csv); assert.equal(got.size, 21); assert.deepEqual(got.get(3), ["A", 60, 82, 0.4, 0.1, 0.35]);
  const P = [{ id: 21 }, { id: 99 }], cuts = {}; M.addSavant(P, cuts, [got, new Map()]);
  assert.equal(P[0].x.length, 1); assert.equal(P[1].x, undefined); assert.equal(M.standing(cuts, [["xA", 1]], "ev", 100), 100); assert.equal(M.standing(cuts, [["xA", 1]], "ev", 90), 50);
  assert.equal(M.readSavant("A", "<html>").size, 0);
});

test("someone released or only on a team outside MLB is out, and worth a dollar at most", () => {
  const e = (code, team, isActive, statusDate) => ({ status: { code }, team, isActive, statusDate }), club = { id: 426, parentOrgId: 120 };
  assert.equal(M.gone({ rosterEntries: [e("RL", club, false, "2026-03-20"), e("ASG", club, false, "2025-04-30")] }), true);
  assert.equal(M.gone({ rosterEntries: [e("RL", club, false, "2026-03-20"), e("A", club, true, "2026-05-01")] }), false, "signed again");
  assert.equal(M.gone({ rosterEntries: [e("FA", club, false, "2025-11-06"), e("A", { id: 668, parentOrgId: 11 }, true, "2026-04-01")] }), true, "Mexican League");
  assert.equal(M.gone({ rosterEntries: [] }), false); assert.equal(M.gone({}), false); assert.equal(M.gone({ mlbDebutDate: "2020-01-01", rosterEntries: [e("FA", { id: 145 }, false, "2026-10-29")] }), false);
  const p = { id: 1, out: 1, v: 2.4, m: 2.3, d: D };
  for (const w of [true, false, M.EVEN.map((_, i) => i === 11 ? 1 : 2)]) assert.ok(M.view(p, { adj: 1 }, null, w).fair <= 1);
});

test("the year of a 1st Bowman auto comes from the checklists", () => {
  assert.equal(firstAuto({ id: 686982, n: "Jared McKenzie", org: "WSN" }), 2022);
  assert.equal(firstAuto({ id: 1, n: "Nobody Here", org: "WSN" }), null);
});

test("the G&G price bends down under $20, to $1, without changing anyone's place", () => {
  const at = (usd, w = true) => M.view({ id: 1, v: Math.log(usd), m: Math.log(usd) }, null, null, w).fair;
  assert.equal(Math.round(at(169)), 169); assert.equal(Math.round(at(20)), 20); assert.equal(Math.round(at(15)), 9); assert.equal(Math.round(at(10)), 3); assert.equal(at(4), 1);
  assert.equal(Math.round(at(10, false)), 10, "the list's model is left alone");
  const L = [7.5, 9, 12, 16, 19, 21, 50].map((x) => at(x)); assert.deepEqual(L, [...L].sort((a, b) => a - b));
});
