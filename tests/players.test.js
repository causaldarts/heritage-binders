import test from "node:test";
import assert from "node:assert/strict";
import { against, cardWorth, cardYear, costOf, ladder, left, owner, ranker, score, shipNote, worthTag } from "../site/players.js";

const player = (id, n, v) => ({ id, n, v, mine: v, org: "MIL", pos: "SS" });
const stats = { at: 1, players: [player(1, "José Star", Math.log(30)), player(2, "Al Mojo", Math.log(10))] };
const rk = ranker({ setup: { list: {} }, stats, prices: {} });
const base = score(rk.stats.players[0], rk).fair;

test("prices a listing from its title: the G&G score times the parallel's rate", () => {
  const plain = cardWorth("2025 Bowman Chrome Jose Star 1st Auto", rk), ref = cardWorth("2025 Bowman Chrome Jose Star 1st Auto Refractor /499", rk);
  assert.ok(base > 0); assert.equal(plain.p.id, 1); assert.equal(plain.value, base); assert.equal(plain.first, true);
  assert.equal(ref.value, base * 1.6);
  assert.equal(cardWorth("2025 Bowman Chrome Jose Star Auto", rk).first, false);
  assert.equal(!!cardWorth("2025 Bowman Chrome Jose Star 1st Auto PSA 10", rk).graded, true);
});

test("gives no price to lots, other brands, other players, or before the ranker has loaded", () => {
  for (const t of ["Lot of 5 Jose Star Bowman autos", "2025 Topps Chrome Jose Star Auto", "2025 Bowman Chrome Some Pitcher 1st Auto", "2025 Bowman Chrome Jose Star"]) assert.equal(cardWorth(t, rk), null, t);
  assert.equal(cardWorth("2025 Bowman Chrome Jose Star 1st Auto", ranker(null)), null);
});

test("compares a listing with that price, shipping included, and escapes what it shows", () => {
  const w = { p: { id: 1, n: "<b>x" }, value: 100, label: "base", times: 1, first: true };
  assert.equal(against({ bid: 70, shipping: 5 }, w).off, 0.25); assert.equal(against({ bid: 0 }, w), null);
  const tag = worthTag({ bid: 70, shipping: 5, auction: true }, w);
  assert.match(tag, /25% under so far/); assert.match(tag, /good/); assert.doesNotMatch(tag, /<b>x/);
  assert.match(worthTag({ bid: 120 }, w), /20% over/); assert.match(worthTag({ bid: 50, shipping: null }, w), /before shipping/); assert.doesNotMatch(tag, /before shipping/);
  const gone = worthTag({ bid: 1, shipping: 0 }, { ...w, p: { ...w.p, out: 1 } }); assert.match(gone, /not with a team/); assert.doesNotMatch(gone, /gg-worth good/);
  assert.equal(costOf({ bid: 1, shipping: 9.99 }), 10.99); assert.equal(shipNote({ bid: 1, shipping: 5.5, shipType: "CALCULATED" }), "$1 + about $5.50 ship"); assert.equal(shipNote({ bid: 1, shipping: null }), "plus shipping");
});

test("lists parallels cheapest base first, and works on an answer with no list (friends and guests)", () => {
  const L = ladder(rk.stats.players[0], rk); assert.equal(L[0][0], "Refractor"); assert.equal(L[0][2][1], base * 1.6); assert.equal(L.at(-1)[0], "Superfractor");
  assert.ok(ranker({ stats, prices: {} }).ready); assert.equal(owner, false);
  assert.equal(left(new Date(Date.now() - 1e6)), "ended"); assert.match(left(new Date(Date.now() + 2 * 36e5 + 9e4)), /^2h 1m left$/);
});

test("a card's year comes from its title, or else from the player's 1st Bowman auto", () => {
  assert.equal(cardYear("2023 Bowman Chrome Jose Star 1st Auto", { b: 2024 }), 2023);
  assert.equal(cardYear("Jose Star Bowman Chrome 1st Auto /150", { b: 2025 }), 2025);
  assert.equal(cardYear("Jose Star Bowman Chrome 1st Auto", { b: -2025 }), 0); assert.equal(cardYear("Jose Star Auto", null), 0);
});
