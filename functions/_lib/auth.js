// Owner sign-in for the Cloudflare version: same rules as before.
// One password in the ADMIN_PASSWORD setting; a sign-in token lasts 60 days.
const DAYS = 60;
const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hmac(key, msg) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(msg));
}
function same(a, b) {               // constant-time compare of two strings
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const secret = (env) => env.ADMIN_PASSWORD || "";
const sign = async (env, payload) => b64url(await hmac("heritage:" + secret(env), payload));

export async function passwordMatches(env, given) {
  if (!secret(env)) return false;
  return same(b64url(await hmac("pw", String(given))), b64url(await hmac("pw", secret(env))));
}
export async function makeToken(env) {
  const exp = String(Date.now() + DAYS * 864e5);
  return exp + "." + (await sign(env, exp));
}
export async function isOwner(request, env) {
  if (!secret(env)) return false;
  const m = /^Bearer (\d+)\.([\w-]+)$/.exec(request.headers.get("authorization") || "");
  return !!m && +m[1] > Date.now() && same(m[2], await sign(env, m[1]));
}
// ---------- friend sign-in ----------
// Each consignment friend has their own sign-in code (set on /consign). Signed in, a friend can use
// Auction Watch and see their own consignment page, nothing else. Token: f.<friend id>.<expiry>.<signature>.
// The signature covers the friend's current code, so "New sign-in code" signs that friend out everywhere.
const FRIEND_DAYS = 90;
const friendSig = (env, id, exp, login) => sign(env, "friend|" + id + "|" + exp + "|" + login);
export const normCode = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export async function friendByCode(env, code) {
  const c = normCode(code);
  if (!env.DB || c.length !== 8) return null;
  try { return await env.DB.prepare("SELECT id, name, login FROM cs_friends WHERE login = ?").bind(c).first(); } catch { return null; }
}
export async function makeFriendToken(env, f) {
  const exp = String(Date.now() + FRIEND_DAYS * 864e5);
  return "f." + f.id + "." + exp + "." + (await friendSig(env, f.id, exp, f.login));
}
// ---------- Auction Watch guests ----------
// Friends who don't consign get a code that opens Auction Watch only (no consignment page).
// Made, reset and removed by the owner on /auctions. Token: g.<guest id>.<expiry>.<signature>; the
// signature covers the guest's current code, so a new code (or removing them) signs them out everywhere.
const guestSig = (env, id, exp, login) => sign(env, "guest|" + id + "|" + exp + "|" + login);
export async function guestDb(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS aw_guests (id TEXT PRIMARY KEY, name TEXT NOT NULL, login TEXT UNIQUE NOT NULL, created INTEGER)").run();
  return env.DB;
}
export async function guestByCode(env, code) {
  const c = normCode(code);
  if (!env.DB || c.length !== 8) return null;
  try { return await (await guestDb(env)).prepare("SELECT id, name, login FROM aw_guests WHERE login = ?").bind(c).first(); } catch { return null; }
}
export async function makeGuestToken(env, g) {
  const exp = String(Date.now() + FRIEND_DAYS * 864e5);
  return "g." + g.id + "." + exp + "." + (await guestSig(env, g.id, exp, g.login));
}

// Who is asking: { role: "owner" } | { role: "friend", id, name } | { role: "guest", id, name } | null
export async function whoIs(request, env) {
  if (await isOwner(request, env)) return { role: "owner" };
  if (!secret(env) || !env.DB) return null;
  const g = /^Bearer g\.([\w-]{6,40})\.(\d+)\.([\w-]+)$/.exec(request.headers.get("authorization") || "");
  if (g) {
    if (+g[2] <= Date.now()) return null;
    let row = null;
    try { row = await (await guestDb(env)).prepare("SELECT id, name, login FROM aw_guests WHERE id = ?").bind(g[1]).first(); } catch {}
    if (!row || !same(g[3], await guestSig(env, row.id, g[2], row.login))) return null;
    return { role: "guest", id: row.id, name: row.name };
  }
  const m = /^Bearer f\.([\w-]{6,40})\.(\d+)\.([\w-]+)$/.exec(request.headers.get("authorization") || "");
  if (!m || +m[2] <= Date.now()) return null;
  let f = null;
  try { f = await env.DB.prepare("SELECT id, name, login FROM cs_friends WHERE id = ?").bind(m[1]).first(); } catch {}
  if (!f || !f.login || !same(m[3], await friendSig(env, f.id, m[2], f.login))) return null;
  return { role: "friend", id: f.id, name: f.name };
}

// ---------- slowing down guessing ----------
// After 10 wrong passwords or codes from one address in 15 minutes, that address waits out the 15 minutes.
const WINDOW = 15 * 60e3, MAX_TRIES = 10;
const ipOf = (request) => request.headers.get("cf-connecting-ip") || "unknown";
async function triesTable(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS login_fails (ip TEXT PRIMARY KEY, n INTEGER NOT NULL, since INTEGER NOT NULL)").run();
  return env.DB;
}
export async function lockedOut(env, request) {
  if (!env.DB) return false;
  const r = await (await triesTable(env)).prepare("SELECT n, since FROM login_fails WHERE ip = ?").bind(ipOf(request)).first();
  return !!r && r.since > Date.now() - WINDOW && r.n >= MAX_TRIES;
}
export async function noteFail(env, request) {
  if (!env.DB) return;
  const now = Date.now();
  await (await triesTable(env)).prepare(`INSERT INTO login_fails (ip, n, since) VALUES (?, 1, ?)
    ON CONFLICT(ip) DO UPDATE SET n = CASE WHEN since > ? THEN n + 1 ELSE 1 END, since = CASE WHEN since > ? THEN since ELSE ? END`)
    .bind(ipOf(request), now, now - WINDOW, now - WINDOW, now).run();
}
export async function clearFails(env, request) {
  if (env.DB) await (await triesTable(env)).prepare("DELETE FROM login_fails WHERE ip = ?").bind(ipOf(request)).run();
}

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// Collection records live in a small D1 (SQLite) table: one row per binder.
export async function db(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS docs (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated INTEGER)").run();
  return env.DB;
}
export async function getDoc(env, key) {
  const row = await (await db(env)).prepare("SELECT v FROM docs WHERE k = ?").bind(key).first();
  return row ? JSON.parse(row.v) : null;
}
export async function putDoc(env, key, doc) {
  await (await db(env)).prepare("INSERT INTO docs (k, v, updated) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated = excluded.updated")
    .bind(key, JSON.stringify(doc), Date.now()).run();
}
export function setupProblem(env) {
  const missing = [];
  if (!env.ADMIN_PASSWORD) missing.push("ADMIN_PASSWORD");
  if (!env.DB) missing.push("DB (D1 database binding)");
  if (!env.PHOTOS) missing.push("PHOTOS (KV namespace binding)");
  return missing.length ? "Site setup is missing: " + missing.join(", ") : "";
}
