// The owner's own collection: what each card cost, and what it sold for once it's gone. Money is in whole cents, per card.
import { ensure } from "./guard.js";

// sold_at empty = still owned. sale_key says which sale took it: "ebay:<item>:<order>" or "collx:<order>#<n>".
export async function ownedDb(env) {
  await ensure(env, `CREATE TABLE IF NOT EXISTS owned (id TEXT PRIMARY KEY, title TEXT NOT NULL, player TEXT, qty INTEGER NOT NULL DEFAULT 1,
    paid INTEGER, bought_at INTEGER, value INTEGER, note TEXT, src TEXT, who INTEGER, ebay_id TEXT, sold_at INTEGER, platform TEXT, sale INTEGER,
    net INTEGER, sale_key TEXT, added INTEGER NOT NULL, updated INTEGER NOT NULL)`);
  // The owner's own CollX sales, by card name (CollX has no connection, so these come from the CollX sorter on /consign).
  await ensure(env, "CREATE TABLE IF NOT EXISTS owned_collx (key TEXT PRIMARY KEY, title TEXT NOT NULL, sale INTEGER, net INTEGER, sold_at INTEGER NOT NULL)");
  // Sales the owner said weren't from the collection.
  return ensure(env, "CREATE TABLE IF NOT EXISTS owned_skips (key TEXT PRIMARY KEY)");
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
