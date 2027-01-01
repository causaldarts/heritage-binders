// The owner's own collection: what each card cost, and what it sold for once it's gone. Money is in whole cents, per card.
import { ensure } from "./guard.js";

// sold_at empty = still owned. sale_key says which sale took it: "ebay:<item>:<order>" or "collx:<order>#<n>".
// via: "sale" = only known from its sale, "listing" = came in from an eBay listing. prices: the last sold-price lookup, as JSON.
export async function ownedDb(env) {
  await ensure(env, `CREATE TABLE IF NOT EXISTS owned (id TEXT PRIMARY KEY, title TEXT NOT NULL, player TEXT, qty INTEGER NOT NULL DEFAULT 1,
    paid INTEGER, bought_at INTEGER, value INTEGER, note TEXT, src TEXT, who INTEGER, ebay_id TEXT, sold_at INTEGER, platform TEXT, sale INTEGER,
    net INTEGER, sale_key TEXT, added INTEGER NOT NULL, updated INTEGER NOT NULL)`);
  // The owner's own CollX sales, by card name (CollX has no connection, so these come from the CollX sorter on /consign).
  await ensure(env, "CREATE TABLE IF NOT EXISTS owned_collx (key TEXT PRIMARY KEY, title TEXT NOT NULL, sale INTEGER, net INTEGER, sold_at INTEGER NOT NULL)");
  // Bought on eBay or CollX (buys.js): what came in, and the listing's photos on the card it became.
  await ensure(env, `CREATE TABLE IF NOT EXISTS owned_buys (key TEXT PRIMARY KEY, platform TEXT NOT NULL, item TEXT, title TEXT NOT NULL, player TEXT, qty INTEGER NOT NULL DEFAULT 1,
    cost INTEGER, at INTEGER NOT NULL, cat TEXT, pics TEXT, looked INTEGER NOT NULL DEFAULT 0, done TEXT NOT NULL DEFAULT '', dead INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL)`);
  // The owner's live eBay listings, once read (buys.js). done: '' = not decided yet, added = became a card, have = it was
  // already here, no = left out.
  await ensure(env, `CREATE TABLE IF NOT EXISTS owned_lists (item TEXT PRIMARY KEY, cat TEXT, sport TEXT, player TEXT, pics TEXT, qty INTEGER NOT NULL DEFAULT 1,
    looked INTEGER NOT NULL DEFAULT 0, done TEXT NOT NULL DEFAULT '')`);
  await addColumns(env);
  // Sales the owner said weren't from the collection.
  return ensure(env, "CREATE TABLE IF NOT EXISTS owned_skips (key TEXT PRIMARY KEY)");
}
const widened = new WeakSet();
async function addColumns(env) {
  if (widened.has(env.DB)) return;
  const have = new Set((await env.DB.prepare("SELECT name FROM pragma_table_info('owned')").all()).results.map((r) => r.name));
  for (const [n, t] of [["photos", "TEXT"], ["buy_key", "TEXT"], ["tab", "TEXT"], ["photo_try", "INTEGER NOT NULL DEFAULT 0"], ["via", "TEXT"], ["prices", "TEXT"]])
    if (!have.has(n)) await env.DB.prepare(`ALTER TABLE owned ADD COLUMN ${n} ${t}`).run().catch((e) => { if (!/duplicate/i.test(e.message)) throw e; });
  widened.add(env.DB);
}
export async function saveOwnCollx(env, rows) {
  const n = {}, list = rows.map((r) => ({ ...r, key: "collx:" + r.order + "#" + (n[r.order] = (n[r.order] || 0) + 1) })).filter((r) => r.title);
  if (!list.length) return;
  await (await ownedDb(env)).prepare(`INSERT INTO owned_collx (key, title, sale, net, sold_at)
    SELECT value ->> 'key', value ->> 'title', value ->> 'sale', value ->> 'net', value ->> 'soldAt' FROM json_each(?) WHERE true
    ON CONFLICT(key) DO UPDATE SET title = excluded.title, sale = excluded.sale, net = excluded.net, sold_at = excluded.sold_at`).bind(JSON.stringify(list)).run();
}
// A cancelled or refunded sale: its cards are back in the collection.
export async function unsell(env, keys) {
  await (await ownedDb(env)).prepare(`UPDATE owned SET sold_at = NULL, platform = NULL, sale = NULL, net = NULL, sale_key = NULL, updated = ?
    WHERE sale_key IN (SELECT value FROM json_each(?))`).bind(Date.now(), JSON.stringify(keys)).run();
}
