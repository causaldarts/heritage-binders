// The owner's prospect ranker (/ranker). The page does the work in the browser (site/ranker-math.js) and keeps here:
// GET                             -> { setup, stats, prices, owned }   owned: players with a card on /collection
// PUT ?part=setup  { model, mine, list, listName, listBy, listDate }   the two models and the rankings list, loaded from a file
// PUT ?part=stats  { at, season, players, cuts }               the last stats pull, scored
// POST { id, price }              -> the owner's own price for a player; no price takes it off
import { isOwner, json, getDoc, putDoc } from "../_lib/auth.js";
import { ensure } from "../_lib/guard.js";
import { ownedDb } from "../_lib/owned.js";

const MAX = 1_900_000;                       // D1 keeps up to 2 MB in a row
const prices = (env) => ensure(env, "CREATE TABLE IF NOT EXISTS ranker_prices (id INTEGER PRIMARY KEY, price REAL NOT NULL, at INTEGER NOT NULL)");
const PARTS = {
  setup: (b) => b.model && Array.isArray(b.model.trees) && Array.isArray(b.model.names) && b.list && typeof b.list === "object" && !Array.isArray(b.list),
  stats: (b) => Array.isArray(b.players) && b.players.length > 0 && Number.isInteger(b.season) && b.at > 0,
};

export async function onRequest({ request, env }) {
  if (!env.DB) return json({ error: "Site setup is missing: DB (D1 database binding)" }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);

  if (request.method === "GET") {
    const [setup, stats, mine, cards] = await Promise.all([getDoc(env, "ranker/setup"), getDoc(env, "ranker/stats"), (await prices(env)).prepare("SELECT id, price, at FROM ranker_prices").all(),
      (await ownedDb(env)).prepare("SELECT DISTINCT player FROM owned WHERE sold_at IS NULL AND player != ''").all()]);
    return json({ setup, stats, prices: Object.fromEntries(mine.results.map((r) => [r.id, { p: r.price, at: r.at }])), owned: cards.results.map((r) => r.player) });
  }
  if (request.method === "PUT") {
    const part = new URL(request.url).searchParams.get("part");
    if (!Object.hasOwn(PARTS, part)) return json({ error: "unknown part" }, 400);
    const text = await request.text();
    if (new TextEncoder().encode(text).length > MAX) return json({ error: "That file is too big." }, 413);
    let b = null; try { b = JSON.parse(text); } catch {}
    if (!b || !PARTS[part](b)) return json({ error: "That isn't a ranker file." }, 400);
    await putDoc(env, "ranker/" + part, b);
    return json({ ok: true });
  }
  if (request.method === "POST") {
    const b = (await request.json().catch(() => null)) || {}, DB = await prices(env);
    if (!Number.isInteger(b.id) || b.id <= 0) return json({ error: "unknown player" }, 400);
    if (b.price === null || b.price === "") { await DB.prepare("DELETE FROM ranker_prices WHERE id = ?").bind(b.id).run(); return json({ ok: true, price: null }); }
    const p = Math.round(+b.price * 100) / 100;
    if (!(p > 0 && p < 1e6)) return json({ error: "Enter a price in dollars." }, 400);
    const at = Date.now();
    await DB.prepare("INSERT INTO ranker_prices (id, price, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET price = excluded.price, at = excluded.at").bind(b.id, p, at).run();
    return json({ ok: true, price: { p, at } });
  }
  return json({ error: "not allowed" }, 405);
}
