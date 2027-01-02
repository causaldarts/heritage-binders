// The owner's own collection: what each card cost, and what it sold for once it's gone. Money is in whole cents, per card.
import { ensure } from "./guard.js";

// sold_at empty = still owned. sale_key says which sale took it: "ebay:<item>:<order>" or "collx:<order>#<n>".
// via: "sale" = only known from its sale, "listing" = came in from an eBay listing,
// "photo" = photographed first. stage: "list" = to list, "listed" = listed somewhere, "keep"; empty: the page works it out (stageOf).
// checked: 0 = the title is only a guess from the photo, with `matches` to pick from. grade: the last grade-or-skip answer.
// alone: the owner said a photographed card isn't one of the others. prices: the last sold-price lookup, as JSON.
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
  await ensure(env, "CREATE TABLE IF NOT EXISTS owned_thumbs (photo TEXT PRIMARY KEY, data TEXT NOT NULL)");
  await addColumns(env);
  // Sales the owner said weren't from the collection.
  return ensure(env, "CREATE TABLE IF NOT EXISTS owned_skips (key TEXT PRIMARY KEY)");
}
const widened = new WeakSet();
async function addColumns(env) {
  if (widened.has(env.DB)) return;
  const have = new Set((await env.DB.prepare("SELECT name FROM pragma_table_info('owned')").all()).results.map((r) => r.name));
  for (const [n, t] of [["photos", "TEXT"], ["buy_key", "TEXT"], ["tab", "TEXT"], ["photo_try", "INTEGER NOT NULL DEFAULT 0"], ["via", "TEXT"], ["prices", "TEXT"],
    ["stage", "TEXT"], ["box", "TEXT"], ["matches", "TEXT"], ["checked", "INTEGER"], ["grade", "TEXT"], ["alone", "INTEGER NOT NULL DEFAULT 0"]])
    if (!have.has(n)) await env.DB.prepare(`ALTER TABLE owned ADD COLUMN ${n} ${t}`).run().catch((e) => { if (!/duplicate/i.test(e.message)) throw e; });
  await bringPhotos(env.DB);
  widened.add(env.DB);
}
// The photo library used to keep its own records (card_photos). Each becomes a card here once, with its photos, name, place
// and grade answer. The old rows stay as they were, marked as moved.
async function bringPhotos(DB) {
  if (!(await DB.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'card_photos'").first())) return;
  const have = new Set((await DB.prepare("SELECT name FROM pragma_table_info('card_photos')").all()).results.map((r) => r.name));
  for (const [n, t] of [["matches", "TEXT"], ["checked", "INTEGER"], ["grade", "TEXT"], ["moved", "INTEGER"]])
    if (!have.has(n)) await DB.prepare(`ALTER TABLE card_photos ADD COLUMN ${n} ${t}`).run().catch((e) => { if (!/duplicate/i.test(e.message)) throw e; });
  if (!(await DB.prepare("SELECT 1 FROM card_photos WHERE moved IS NULL LIMIT 1").first())) return;
  await DB.batch([
    DB.prepare(`INSERT OR IGNORE INTO owned (id, title, player, photos, via, stage, box, matches, checked, grade, added, updated)
      SELECT id, title, '', CASE WHEN back IS NULL THEN json_array('/_blob/' || front) ELSE json_array('/_blob/' || front, '/_blob/' || back) END, 'photo',
        CASE status WHEN 'listed' THEN 'listed' ELSE 'list' END, box, matches, checked, grade, added, added FROM card_photos WHERE moved IS NULL`),
    DB.prepare("INSERT OR IGNORE INTO owned_thumbs (photo, data) SELECT front, thumb FROM card_photos WHERE moved IS NULL AND thumb <> ''"),
    DB.prepare("UPDATE card_photos SET moved = 1 WHERE moved IS NULL AND id IN (SELECT id FROM owned)"),
  ]);
}

// ---------- a card, as the page gets it ----------
const COLS = `id, title, player, qty, paid, bought_at AS boughtAt, value, note, src, who, ebay_id AS ebayId, sold_at AS soldAt, platform, sale, net, sale_key AS saleKey,
  buy_key AS buyKey, tab, photos, photo_try AS photoTry, via, prices, stage, box, matches, checked, grade, alone, added`;
const parse = (s, or) => { try { return s ? JSON.parse(s) : or; } catch { return or; } };
const out = (c) => c && { ...c, photos: parse(c.photos, []), prices: parse(c.prices, null), matches: parse(c.matches, []), grade: parse(c.grade, null) };
export const allCards = async (DB) => (await DB.prepare(`SELECT ${COLS} FROM owned ORDER BY added DESC, rowid`).all()).results.map(out);
export const oneCard = async (DB, id) => out(await DB.prepare(`SELECT ${COLS} FROM owned WHERE id = ?`).bind(String(id)).first());

// Small pictures for the lists, by photo. A photo without one is shown whole.
export const isThumb = (s) => typeof s === "string" && s.length > 0 && s.length <= 60 * 1024 && /^[A-Za-z0-9+/]+={0,2}$/.test(s);
export async function saveThumb(env, photo, data) {
  if (isThumb(data)) await (await ownedDb(env)).prepare("INSERT OR IGNORE INTO owned_thumbs (photo, data) VALUES (?, ?)").bind(photo, data).run();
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
