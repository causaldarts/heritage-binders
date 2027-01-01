import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { onRequest } from "../functions/api/ranker.js";
import { makeToken } from "../functions/_lib/auth.js";
import * as M from "../site/ranker-math.js";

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

test("scores a season, leaves out big leaguers and tiny samples unless asked", () => {
  const seasons = { 2026: M.readSeason({ 14: body }) }, drafts = M.readDrafts({ 2026: draft }), plan = { season: 2026, weight: 1 };
  const L = M.rank(model, seasons, drafts, plan);
  assert.deepEqual(L.map((p) => p.n).sort(), ["Joe Average", "José Star", "New Draftee"]);
  const star = L.find((p) => p.id === 1);
  assert.equal(star.lv, "A"); assert.equal(star.org, "MIL"); assert.equal(star.age, 20); assert.equal(star.s[8], 0.08); assert.equal(star.v, 3);
  assert.equal(L.find((p) => p.id === 5).org, "ARI");
  assert.ok(M.rank(model, seasons, drafts, plan, new Set([3, "fewchances"])).some((p) => p.id === 3));
  assert.equal(M.rank(model, seasons, drafts, plan, new Set([3, "fewchances"])).length, 5);
});

test("early in a season last year's line still counts", () => {
  const seasons = { 2026: M.readSeason({ 14: body }), 2027: new Map() }, L = M.rank(model, seasons, new Map(), { season: 2027, weight: 0.05 });
  assert.equal(L[0].n, "José Star"); assert.equal(L[0].yr, 2026); assert.equal(L[0].v, 3);
});

test("a loaded list sets fair value, and stats move it afterwards", () => {
  const rows = M.listRows([["Title"], ["Rank", "Player", "Team", "Age", "Price", "Expected"], [1, "Jose Star Jr.", "MIL", 20, "$100", 150], [2, "Nobody Known", "X", 20, "-", 90], [3, "Jose Star", "MIL", 27, 10, 20]]);
  assert.equal(rows.length, 3); assert.equal(rows[1].price, null);
  const p = { id: 1, n: "José Star", age: 20, v: 4 }, { list, missing } = M.matchList(rows, [p]);
  assert.deepEqual(missing, ["Nobody Known", "Jose Star"]);
  const v = M.view(p, list[1]); assert.equal(Math.round(v.fair), 150); assert.equal(v.score, 4); assert.equal(v.action, "Buy");
  assert.ok(Math.abs(M.view({ ...p, v: 4.1 }, list[1]).fair - 150 * Math.exp(0.1)) < 0.05);
  assert.equal(Math.round(M.view(p, list[1], null, true).fair), 55);
  assert.equal(M.view(p, list[1], { p: 300 }).score, 2);
});

test("the site keeps the setup, the stats and the owner's prices, for the owner only", async () => {
  const e = { ADMIN_PASSWORD: "pw", DB: d1() };
  for (const m of ["GET", "PUT", "POST"]) assert.equal((await call(e, m, "", m === "GET" ? undefined : {}, "nope")).status, 401);
  assert.deepEqual(await call(e, "GET", ""), { status: 200, setup: null, stats: null, prices: {} });
  assert.equal((await call(e, "PUT", "?part=setup", { model })).status, 400);
  assert.equal((await call(e, "PUT", "?part=other", {})).status, 400);
  assert.equal((await call(e, "PUT", "?part=setup", { model, list: { 1: { f: 150 } } })).ok, true);
  assert.equal((await call(e, "PUT", "?part=stats", { at: 5, season: 2026, players: [{ id: 1 }] })).ok, true);
  assert.equal((await call(e, "POST", "", { id: 1, price: 41.256 })).price.p, 41.26);
  for (const b of [{ id: 1, price: 0 }, { id: 1, price: "x" }, { id: "1", price: 5 }]) assert.equal((await call(e, "POST", "", b)).status, 400);
  let got = await call(e, "GET", ""); assert.equal(got.prices[1].p, 41.26); assert.equal(got.setup.list[1].f, 150); assert.equal(got.stats.season, 2026);
  await call(e, "POST", "", { id: 1, price: null }); got = await call(e, "GET", ""); assert.deepEqual(got.prices, {});
});
