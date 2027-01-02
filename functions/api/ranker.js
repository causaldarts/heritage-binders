// The prospect ranker (/ranker). Friends and guests see the G&G rankings (shared() below) and can change nothing; the rest is the
// owner's. The page does the work in the browser (site/ranker-math.js) and keeps here:
// GET                             -> { setup, stats, prices, owned, weights, watch, last }   owned: players with a card on /collection;
//                                    last: the newest day in the history
// GET ?part=history&id=           -> { days: [[day, G&G rank, G&G price, list-model price, market price]], prices: [[at, price, source]] }
// GET ?part=moves&days=7          -> { from, to, up, down }   the biggest G&G rank moves between two saved days
// GET ?part=calls                 -> { calls: [{ id, model, at, score, price, fair }] }   every first Strong Buy at a price
// PUT ?part=setup  { model, mine, list, listName, listBy, listDate, ranks }   the two models, the rankings list and public prospect rankings, loaded from a file
// PUT ?part=stats  { at, season, players, cuts }         the last stats pull, scored
// PUT ?part=weights { gg, versions: [{ name, w }] }      the G&G score's weights and the owner's saved versions
// PUT ?part=rates { at, sets }    what parallels sell for against a base auto, by year and release (measure in collection-math.js)
// PUT ?part=history { rows, calls }                      today's ranks and prices (dayRecord)
// POST { id, price }              -> the owner's own price for a player; no price takes it off
// POST { id, sold: { price, n } } -> a price worked out from sold listings
// POST { look: name, days }       -> { sales }           one paid CompSniper search for a player's autos; an answer up to days old (1) is reused
// POST { id, watch, target, buy } -> star a player (watch: false takes it off); target: the owner's own buy price
// POST { seen: { id: 0 | 1 } }    -> whether each watched player was a buy when the owner last looked
import { whoIs, json, getDoc, putDoc } from "../_lib/auth.js";
import { ensure, today } from "../_lib/guard.js";
import { cs, listOf, metered } from "../_lib/compsniper.js";
import { soldProblem } from "../_lib/sold.js";
import { ownedDb } from "../_lib/owned.js";

const MAX = 1_900_000;                       // D1 keeps up to 2 MB in a row
const DAY = 864e5;
const prices = (env) => ensure(env, "CREATE TABLE IF NOT EXISTS ranker_prices (id INTEGER PRIMARY KEY, price REAL NOT NULL, at INTEGER NOT NULL)");
async function tables(env) {
  await ensure(env, "CREATE TABLE IF NOT EXISTS ranker_sold (id INTEGER PRIMARY KEY, price REAL NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL)");
  await ensure(env, "CREATE TABLE IF NOT EXISTS ranker_price_log (id INTEGER NOT NULL, at INTEGER NOT NULL, price REAL NOT NULL, src TEXT NOT NULL, PRIMARY KEY (id, at))");
  await ensure(env, "CREATE TABLE IF NOT EXISTS ranker_history (day TEXT PRIMARY KEY, v TEXT NOT NULL)");
  await ensure(env, "CREATE TABLE IF NOT EXISTS ranker_calls (id INTEGER NOT NULL, model TEXT NOT NULL, price REAL NOT NULL, at INTEGER NOT NULL, score REAL NOT NULL, fair REAL NOT NULL, PRIMARY KEY (id, model, price))");
  await ensure(env, "CREATE TABLE IF NOT EXISTS ranker_watch (id INTEGER PRIMARY KEY, target REAL, buy INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)");
  return prices(env);
}
const weightsOk = (w) => Array.isArray(w) && w.length === 12 && w.every((x, i) => typeof x === "number" && x >= (i === 11 ? -1 : 0) && x <= (i === 11 ? 1 : 12));
const PARTS = {
  setup: (b) => b.model && Array.isArray(b.model.trees) && Array.isArray(b.model.names) && b.list && typeof b.list === "object" && !Array.isArray(b.list),
  stats: (b) => Array.isArray(b.players) && b.players.length > 0 && Number.isInteger(b.season) && b.at > 0,
  weights: (b) => weightsOk(b.gg) && Array.isArray(b.versions) && b.versions.length <= 12 && new Set(b.versions.map((v) => v?.name)).size === b.versions.length
    && b.versions.every((v) => v && typeof v.name === "string" && v.name.trim() && v.name.length <= 30 && weightsOk(v.w)),
  rates: (b) => b.at > 0 && b.sets && typeof b.sets === "object" && !Array.isArray(b.sets) && Object.keys(b.sets).length > 0
    && Object.entries(b.sets).every(([k, s]) => /^20\d\d\|[02]$/.test(k) && s && typeof s === "object" && Object.entries(s).every(([l, v]) => l.length <= 40 && Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x) && x > 0))),
  history: (b) => b.rows && typeof b.rows === "object" && !Array.isArray(b.rows) && Object.keys(b.rows).length > 0 && Array.isArray(b.calls) && b.calls.length <= 2000
    && Object.entries(b.rows).every(([id, r]) => /^\d{1,9}$/.test(id) && Array.isArray(r) && r.length === 4 && r.every(Number.isFinite))
    && b.calls.every((c) => Array.isArray(c) && Number.isInteger(c[0]) && (c[1] === "gg" || c[1] === "list") && c.slice(2, 5).every((x) => x > 0)),
};
const rows = async (q) => (await q.all()).results;
const dollars = (v) => { const p = Math.round(+v * 100) / 100; return p > 0 && p < 1e6 ? p : null; };
const log = (DB, id, at, price, src) => DB.prepare("INSERT OR REPLACE INTO ranker_price_log (id, at, price, src) VALUES (?, ?, ?, ?)").bind(id, at, price, src).run();

async function owners(env) {
  const DB = await tables(env);
  const [weights, mine, sold] = await Promise.all([getDoc(env, "ranker/weights"), rows(DB.prepare("SELECT id, price, at FROM ranker_prices")), rows(DB.prepare("SELECT id, price, n, at FROM ranker_sold"))]);
  // A price the owner typed stands until they clear it; then the one from sold listings.
  const prices = Object.fromEntries(sold.map((r) => [r.id, { p: r.price, at: r.at, n: r.n }]));
  for (const r of mine) prices[r.id] = { p: r.price, at: r.at };
  return { weights, prices };
}
async function everything(env) {
  const DB = await tables(env);
  const [{ weights, prices }, setup, stats, rates, cards, watch, last] = await Promise.all([owners(env), getDoc(env, "ranker/setup"), getDoc(env, "ranker/stats"), getDoc(env, "ranker/rates"),
    rows((await ownedDb(env)).prepare("SELECT DISTINCT player FROM owned WHERE sold_at IS NULL AND player != ''")),
    rows(DB.prepare("SELECT id, target, buy FROM ranker_watch")), DB.prepare("SELECT MAX(day) AS day FROM ranker_history").first()]);
  return { role: "owner", setup, stats, rates, prices, owned: cards.map((r) => r.player), weights, watch: Object.fromEntries(watch.map((r) => [r.id, { target: r.target, buy: r.buy }])), last: last?.day || null };
}
async function history(env, id) {
  const DB = await tables(env), key = '$."' + id + '"';
  const [days, log] = await Promise.all([rows(DB.prepare("SELECT day, json_extract(v, ?) AS r FROM ranker_history WHERE json_extract(v, ?) IS NOT NULL ORDER BY day").bind(key, key)),
    rows(DB.prepare("SELECT at, price, src FROM ranker_price_log WHERE id = ? ORDER BY at").bind(id))]);
  return { days: days.map((d) => [d.day, ...JSON.parse(d.r)]), prices: log.map((r) => [r.at, r.price, r.src]) };
}
// What friends and guests get: the G&G score's numbers. The rankings list, its prices and the model that follows it stay out, and the
// players come in G&G order because the saved order is that model's. Made once, when the owner saves new stats.
const shareable = ({ at, rev, season, trends, cuts, players }) => players[0].m === undefined ? null
  : { at, rev, season, trends, cuts, players: players.map(({ v, ...p }) => p).sort((a, b) => b.m - a.m) };
async function shared(env) {
  const { prices, weights } = await owners(env);
  return { role: "viewer", setup: { mine: true, list: {} }, stats: await getDoc(env, "ranker/shared"), rates: await getDoc(env, "ranker/rates"), prices, owned: [], weights: weights ? { gg: weights.gg, versions: [] } : null, watch: {}, last: null };
}
// Who moved, among players in the top 300 on either day.
async function moves(env, days) {
  const DB = await tables(env), to = await DB.prepare("SELECT day, v FROM ranker_history ORDER BY day DESC LIMIT 1").first();
  const from = to && (await DB.prepare("SELECT day, v FROM ranker_history WHERE day <= ? ORDER BY day DESC LIMIT 1").bind(new Date(Date.parse(to.day) - days * DAY).toISOString().slice(0, 10)).first());
  if (!from) return { from: null, to: to?.day || null, up: [], down: [] };
  const a = JSON.parse(from.v), b = JSON.parse(to.v), L = [];
  for (const id in b) if (a[id] && Math.min(a[id][0], b[id][0]) <= 300 && a[id][0] !== b[id][0]) L.push({ id: +id, rank: b[id][0], was: a[id][0], price: b[id][1], wasPrice: a[id][1] });
  // Ten spots near the top mean more than ten near the bottom.
  const size = (x) => Math.log(x.was / x.rank); L.sort((x, y) => size(y) - size(x));
  return { from: from.day, to: to.day, up: L.filter((x) => x.rank < x.was).slice(0, 25), down: L.filter((x) => x.rank > x.was).slice(-25).reverse() };
}
const span = (q) => Math.max(1, Math.min(365, parseInt(q.get("days"), 10) || 7));
async function saveDay(env, b) {
  const DB = await tables(env), day = today(), at = Date.now();
  await DB.prepare("INSERT INTO ranker_history (day, v) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET v = excluded.v").bind(day, JSON.stringify(b.rows)).run();
  // After 90 days, Mondays are enough.
  await DB.prepare("DELETE FROM ranker_history WHERE day < ? AND strftime('%w', day) != '1'").bind(new Date(at - 90 * DAY).toISOString().slice(0, 10)).run();
  await DB.prepare("INSERT OR IGNORE INTO ranker_calls (id, model, price, at, score, fair) SELECT value ->> 0, value ->> 1, value ->> 3, ?, value ->> 2, value ->> 4 FROM json_each(?)").bind(at, JSON.stringify(b.calls)).run();
  return json({ ok: true, day });
}
// Sold listings for a player's base auto. One CompSniper request, or none when today's answer is saved.
async function look(env, name, days) {
  name = String(name || "").replace(/[^\p{L}\p{N} .'-]/gu, "").trim().slice(0, 60);
  if (name.length < 4) return json({ error: "unknown player" }, 400);
  const no = soldProblem(env); if (no) return json({ error: no }, 500);
  const key = "ranker/sold/" + name.toLowerCase(), had = await getDoc(env, key);
  if (had && had.at > Date.now() - DAY * Math.max(1, Math.min(30, +days || 1))) return json({ sales: had.sales, saved: true });
  try {
    const j = await metered(env, { role: "owner" }, (e) => cs(e, "/scrape", { keyword: name + " 1st bowman chrome auto", ebaySite: "ebay.com" }));
    const sales = listOf(j).map((l) => ({ title: String(l.title || "").slice(0, 160), price: +(l.soldPrice ?? l.price) || 0, date: l.endedAt || l.soldDate || null })).filter((l) => l.price > 0).slice(0, 240);
    await putDoc(env, key, { at: Date.now(), sales });
    return json({ sales });
  } catch (e) { return json({ error: e.message }, e.status || 502); }
}

export async function onRequest({ request, env }) {
  if (!env.DB) return json({ error: "Site setup is missing: DB (D1 database binding)" }, 500);
  const who = await whoIs(request, env), q = new URL(request.url).searchParams, part = q.get("part");
  if (!who) return json({ error: "sign in first" }, 401);
  if (who.role !== "owner") {
    if (request.method !== "GET") return json({ error: "Only the owner can change this." }, 403);
    if (!part) return json(await shared(env));
    if (part === "history" && /^\d{1,9}$/.test(q.get("id") || "")) return json({ days: (await history(env, +q.get("id"))).days.map((d) => d.slice(0, 3)), prices: [] });
    if (part === "moves") {   // for /movers: who moved, without what the model says they're worth
      const { from, to, up, down } = await moves(env, span(q)), bare = (L) => L.map(({ price, wasPrice, ...x }) => x);
      return json({ from, to, up: bare(up), down: bare(down) });
    }
    return json({ error: "Only the owner can see this." }, 403);
  }

  if (request.method === "GET") {
    if (!part) return json(await everything(env));
    if (part === "history" && /^\d{1,9}$/.test(q.get("id") || "")) return json(await history(env, +q.get("id")));
    if (part === "moves") return json(await moves(env, span(q)));
    if (part === "calls") return json({ calls: await rows((await tables(env)).prepare("SELECT id, model, at, score, price, fair FROM ranker_calls ORDER BY at")) });
    return json({ error: "unknown part" }, 400);
  }
  if (request.method === "PUT") {
    if (!Object.hasOwn(PARTS, part)) return json({ error: "unknown part" }, 400);
    const text = await request.text();
    if (new TextEncoder().encode(text).length > MAX) return json({ error: "That file is too big." }, 413);
    let b = null; try { b = JSON.parse(text); } catch {}
    if (!b || !PARTS[part](b)) return json({ error: "That isn't a ranker file." }, 400);
    if (part === "history") return saveDay(env, b);
    if (part === "stats") { const s = shareable(b); if (s) await putDoc(env, "ranker/shared", s); }
    await putDoc(env, "ranker/" + part, part === "weights" ? { gg: b.gg, versions: b.versions.map((v) => ({ name: v.name.trim(), w: v.w })) } : b);
    return json({ ok: true });
  }
  if (request.method === "POST") {
    const b = (await request.json().catch(() => null)) || {}, DB = await tables(env), at = Date.now();
    if (b.look !== undefined) return look(env, b.look, b.days);
    if (b.seen && typeof b.seen === "object") {
      for (const [id, buy] of Object.entries(b.seen).slice(0, 500)) await DB.prepare("UPDATE ranker_watch SET buy = ? WHERE id = ?").bind(buy ? 1 : 0, +id).run();
      return json({ ok: true });
    }
    if (!Number.isInteger(b.id) || b.id <= 0) return json({ error: "unknown player" }, 400);
    if (b.watch === false) { await DB.prepare("DELETE FROM ranker_watch WHERE id = ?").bind(b.id).run(); return json({ ok: true, watch: null }); }
    if (b.watch === true) {
      const target = b.target ? dollars(b.target) : null, buy = b.buy ? 1 : 0;
      if (b.target && !target) return json({ error: "Enter a price in dollars." }, 400);
      await DB.prepare("INSERT INTO ranker_watch (id, target, buy, at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET target = excluded.target, buy = excluded.buy").bind(b.id, target, buy, at).run();
      return json({ ok: true, watch: { target, buy } });
    }
    if (b.sold) {
      const p = dollars(b.sold.price), n = b.sold.n;
      if (!p || !Number.isInteger(n) || n < 1) return json({ error: "Enter a price in dollars." }, 400);
      await DB.prepare("INSERT INTO ranker_sold (id, price, n, at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET price = excluded.price, n = excluded.n, at = excluded.at").bind(b.id, p, n, at).run();
      await log(DB, b.id, at, p, "sold");
      return json({ ok: true, price: { p, at, n } });
    }
    if (b.price === null || b.price === "") {
      await DB.prepare("DELETE FROM ranker_prices WHERE id = ?").bind(b.id).run();
      const s = await DB.prepare("SELECT price, n, at FROM ranker_sold WHERE id = ?").bind(b.id).first();
      return json({ ok: true, price: s ? { p: s.price, at: s.at, n: s.n } : null });
    }
    const p = dollars(b.price);
    if (!p) return json({ error: "Enter a price in dollars." }, 400);
    await DB.prepare("INSERT INTO ranker_prices (id, price, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET price = excluded.price, at = excluded.at").bind(b.id, p, at).run();
    await log(DB, b.id, at, p, "typed");
    return json({ ok: true, price: { p, at } });
  }
  return json({ error: "not allowed" }, 405);
}
