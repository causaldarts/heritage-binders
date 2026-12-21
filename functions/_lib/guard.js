// Counters behind the sign-in limits and the daily limits on paid lookups. Each count is one SQL statement
// that adds and reads together, so firing many requests at once can't slip past a limit.

// Runs a CREATE TABLE IF NOT EXISTS once per database for this function instance, not before every read.
const made = new WeakMap();
export async function ensure(env, sql) {
  let done = made.get(env.DB);
  if (!done) made.set(env.DB, (done = new Set()));
  if (!done.has(sql)) { await env.DB.prepare(sql).run(); done.add(sql); }
  return env.DB;
}

// ---------- tries within a time window ----------
// Rows: an address ("203.0.113.7"), or a site-wide count ("all", "day", "otp").
async function triesTable(env) {
  return ensure(env, "CREATE TABLE IF NOT EXISTS login_fails (ip TEXT PRIMARY KEY, n INTEGER NOT NULL, since INTEGER NOT NULL)");
}
// Adds one to a count and returns it. The count starts over once its window has passed.
export async function bump(env, key, windowMs) {
  if (!env.DB) return 1;
  const now = Date.now(), from = now - windowMs;
  const r = await (await triesTable(env)).prepare(`INSERT INTO login_fails (ip, n, since) VALUES (?, 1, ?)
    ON CONFLICT(ip) DO UPDATE SET n = CASE WHEN since > ? THEN n + 1 ELSE 1 END, since = CASE WHEN since > ? THEN since ELSE ? END RETURNING n`)
    .bind(key, now, from, from, now).first();
  return r ? r.n : 1;
}
export async function unbump(env, key) {
  if (env.DB) await (await triesTable(env)).prepare("UPDATE login_fails SET n = MAX(0, n - 1) WHERE ip = ?").bind(key).run();
}
export async function clearTries(env, key) {
  if (env.DB) await (await triesTable(env)).prepare("DELETE FROM login_fails WHERE ip = ?").bind(key).run();
}
export async function triesIn(env, key, windowMs) {
  if (!env.DB) return 0;
  const r = await (await triesTable(env)).prepare("SELECT n, since FROM login_fails WHERE ip = ?").bind(key).first();
  return r && r.since > Date.now() - windowMs ? r.n : 0;
}
// Old rows are no use once every window has passed.
export async function tidyTries(env) {
  if (env.DB) await (await triesTable(env)).prepare("DELETE FROM login_fails WHERE since < ?").bind(Date.now() - 2 * 864e5).run();
}

// ---------- amounts used per day ----------
// Days turn over at midnight Central. kind: "look" (sold-price lookups, per person), "cs" (paid CompSniper
// requests, whole site), "cs-extra" (extra requests the owner allowed today), "ebay" (eBay calls).
export const today = (at = Date.now()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date(at));
async function useTable(env) {
  return ensure(env, "CREATE TABLE IF NOT EXISTS api_use (day TEXT NOT NULL, kind TEXT NOT NULL, who TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind, who))");
}
// Uses `cost` of a day's limit. True when it fit; false (and nothing is used) when it would go over.
export async function take(env, kind, who, limit, cost = 1) {
  if (cost > limit) return false;
  const r = await (await useTable(env)).prepare(`INSERT INTO api_use (day, kind, who, n) VALUES (?, ?, ?, ?)
    ON CONFLICT(day, kind, who) DO UPDATE SET n = n + excluded.n WHERE n + excluded.n <= ? RETURNING n`)
    .bind(today(), kind, who, cost, limit).first();
  return !!r;
}
export async function giveBack(env, kind, who, cost = 1) {
  await (await useTable(env)).prepare("UPDATE api_use SET n = MAX(0, n - ?) WHERE day = ? AND kind = ? AND who = ?").bind(cost, today(), kind, who).run();
}
export async function used(env, kind, who) {
  const r = await (await useTable(env)).prepare("SELECT n FROM api_use WHERE day = ? AND kind = ? AND who = ?").bind(today(), kind, who).first();
  return r ? r.n : 0;
}
// [{ day, who, n }] for one kind since a day, newest first.
export async function useSince(env, kind, day) {
  return (await (await useTable(env)).prepare("SELECT day, who, n FROM api_use WHERE kind = ? AND day >= ? AND n > 0 ORDER BY day DESC, n DESC").bind(kind, day).all()).results;
}
