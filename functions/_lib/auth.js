// Sign-in for the owner, friends and Auction Watch guests.
// One owner password in the ADMIN_PASSWORD setting; an owner sign-in lasts 60 days.
import { ensure, bump, unbump, clearTries, tidyTries, triesIn } from "./guard.js";
import { matchStep } from "./totp.js";

const DAYS = 60;
const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hmac(key, msg) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(msg));
}
export function same(a, b) {               // constant-time compare of two strings
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const secret = (env) => env.ADMIN_PASSWORD || "";

// Sign-ins are signed with a random key kept in the database plus the password. The key matters: with the
// password alone, anyone holding a friend's or guest's sign-in could test password guesses against its
// signature on their own computer, as fast as they like, where no lockout applies.
const KEY_DOC = "auth/key";
const keys = new WeakMap();            // per database, for this function instance
async function siteKey(env) {
  if (!env.DB) return "";
  if (keys.has(env.DB)) return keys.get(env.DB);
  let d = await getDoc(env, KEY_DOC);
  if (!d) {
    const fresh = b64url(crypto.getRandomValues(new Uint8Array(32)));
    await env.DB.prepare("INSERT INTO docs (k, v, updated) VALUES (?, ?, ?) ON CONFLICT(k) DO NOTHING").bind(KEY_DOC, JSON.stringify({ key: fresh }), Date.now()).run();
    d = await getDoc(env, KEY_DOC);
  }
  if (!d?.key) throw new Error("sign-in key unavailable");
  keys.set(env.DB, d.key);
  return d.key;
}
export const sign = async (env, payload) => b64url(await hmac("gg2:" + (await siteKey(env)) + ":" + secret(env), payload));
// Sign-ins made before the random key existed still work until they run out, so nobody was signed out by the
// change. The longest of them (90 days) is over by this date; after it only the new kind counts.
const OLD_UNTIL = Date.UTC(2027, 3, 1);
const oldSign = async (env, payload) => b64url(await hmac("heritage:" + secret(env), payload));
const oldOk = async (env, sig, payload) => Date.now() < OLD_UNTIL && same(sig, await oldSign(env, payload));

// Owner settings: { epoch: goes up by one on "sign out everywhere", otp: { secret, on } two-step sign-in }.
const OWNER_DOC = "auth/owner";
export const ownerSettings = async (env) => (env.DB && (await getDoc(env, OWNER_DOC))) || {};
export const saveOwnerSettings = (env, d) => putDoc(env, OWNER_DOC, d);
const ownerPayload = (epoch, exp) => "owner|" + (epoch || 0) + "|" + exp;

export async function passwordMatches(env, given) {
  if (!secret(env)) return false;
  return same(b64url(await hmac("pw", String(given))), b64url(await hmac("pw", secret(env))));
}
export async function makeToken(env) {
  const exp = String(Date.now() + DAYS * 864e5);
  return exp + "." + (await sign(env, ownerPayload((await ownerSettings(env)).epoch, exp)));
}
export async function isOwner(request, env) {
  if (!secret(env)) return false;
  const m = /^Bearer (\d+)\.([\w-]+)$/.exec(request.headers.get("authorization") || "");
  if (!m || +m[1] <= Date.now()) return false;
  const { epoch } = await ownerSettings(env);
  if (same(m[2], await sign(env, ownerPayload(epoch, m[1])))) return true;
  return !epoch && (await oldOk(env, m[2], m[1]));      // "sign out everywhere" ends the old kind too
}
// ---------- friend sign-in ----------
// Each consignment friend has their own sign-in code (set on /consign). Signed in, a friend can use
// Auction Watch and see their own consignment page, nothing else. Token: f.<friend id>.<expiry>.<signature>.
// The signature covers the friend's current code, so "New sign-in code" signs that friend out everywhere.
const FRIEND_DAYS = 90;
const friendPayload = (id, exp, login) => "friend|" + id + "|" + exp + "|" + login;
export const normCode = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export async function friendByCode(env, code) {
  const c = normCode(code);
  if (!env.DB || c.length !== 8) return null;
  try { return await env.DB.prepare("SELECT id, name, login FROM cs_friends WHERE login = ?").bind(c).first(); } catch { return null; }
}
export async function makeFriendToken(env, f) {
  const exp = String(Date.now() + FRIEND_DAYS * 864e5);
  return "f." + f.id + "." + exp + "." + (await sign(env, friendPayload(f.id, exp, f.login)));
}
// ---------- Auction Watch guests ----------
// Friends who don't consign get a code that opens Auction Watch and Grade or skip (no consignment page).
// One guest, SHARED_GUEST, is a single code for any number of people. Limits count per code, so everyone on it
// draws on the same 20 lookups a day.
export const SHARED_GUEST = "shared";
// Made, reset and removed by the owner on /auctions. Token: g.<guest id>.<expiry>.<signature>; the
// signature covers the guest's current code, so a new code (or removing them) signs them out everywhere.
const guestPayload = (id, exp, login) => "guest|" + id + "|" + exp + "|" + login;
const sigOk = async (env, sig, payload) => same(sig, await sign(env, payload)) || (await oldOk(env, sig, payload));
export async function guestDb(env) {
  return ensure(env, "CREATE TABLE IF NOT EXISTS aw_guests (id TEXT PRIMARY KEY, name TEXT NOT NULL, login TEXT UNIQUE NOT NULL, created INTEGER)");
}
export async function guestByCode(env, code) {
  const c = normCode(code);
  if (!env.DB || c.length !== 8) return null;
  try { return await (await guestDb(env)).prepare("SELECT id, name, login FROM aw_guests WHERE login = ?").bind(c).first(); } catch { return null; }
}
export async function makeGuestToken(env, g) {
  const exp = String(Date.now() + FRIEND_DAYS * 864e5);
  return "g." + g.id + "." + exp + "." + (await sign(env, guestPayload(g.id, exp, g.login)));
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
    if (!row || !(await sigOk(env, g[3], guestPayload(row.id, g[2], row.login)))) return null;
    return { role: "guest", id: row.id, name: row.id === SHARED_GUEST ? "" : row.name };
  }
  const m = /^Bearer f\.([\w-]{6,40})\.(\d+)\.([\w-]+)$/.exec(request.headers.get("authorization") || "");
  if (!m || +m[2] <= Date.now()) return null;
  let f = null;
  try { f = await env.DB.prepare("SELECT id, name, login FROM cs_friends WHERE id = ?").bind(m[1]).first(); } catch {}
  if (!f || !f.login || !(await sigOk(env, m[3], friendPayload(f.id, m[2], f.login)))) return null;
  return { role: "friend", id: f.id, name: f.name };
}

// ---------- slowing down guessing ----------
// One address: 10 tries in 15 minutes, right or wrong, counted before the password is looked at.
// Whole site: after 100 failed tries in an hour (someone guessing from many addresses), the owner password only
// works on a device that has signed in as owner before. Friends' codes keep working: they are random and far
// too many to guess.
const WINDOW = 15 * 60e3, MAX_TRIES = 10, SITE_WINDOW = 3600e3, SITE_MAX = 100;
export const DAY = 864e5;
const TOO_MANY = { status: 429, error: "Too many tries. Wait 15 minutes and try again." };
// An IPv6 connection comes with billions of addresses, so those count by network (the first four groups).
export function addressOf(request) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.toLowerCase().split("::"), a = head.split(":").filter(Boolean), b = (tail || "").split(":").filter(Boolean);
  const all = tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}
// Counts this try. null when the address has none left; else { passed(), undo() }.
export async function startTry(env, request) {
  const ip = addressOf(request);
  if ((await bump(env, ip, WINDOW)) > MAX_TRIES) return null;
  return { passed: () => clearTries(env, ip), undo: () => unbump(env, ip) };
}
export async function failedTry(env) {
  await bump(env, "all", SITE_WINDOW);
  await bump(env, "day", DAY);
  await new Promise((r) => setTimeout(r, 800));
}

// A device that has signed in as owner keeps a cookie saying so. It opens nothing by itself.
const DEVICE = "gg_owner_device";
const devicePayload = (epoch, exp) => "device|" + (epoch || 0) + "|" + exp;
export async function deviceCookie(env) {
  const exp = String(Date.now() + 365 * DAY);
  return DEVICE + "=" + exp + "." + (await sign(env, devicePayload((await ownerSettings(env)).epoch, exp))) + "; Path=/api/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict";
}
async function knownDevice(env, request, epoch) {
  const m = new RegExp("(?:^|; )" + DEVICE + "=(\\d+)\\.([\\w-]+)").exec(request.headers.get("cookie") || "");
  return !!m && +m[1] > Date.now() && same(m[2], await sign(env, devicePayload(epoch, m[1])));
}

// Two-step sign-in is on when the owner turned it on at /security. Lost the phone? Setting OWNER_2FA to "off"
// in Cloudflare lets the password alone in again.
export const twoStepOn = (env, settings) => !!settings.otp?.on && String(env.OWNER_2FA || "").toLowerCase() !== "off";
export async function useCode(env, settings, code) {
  const step = await matchStep(settings.otp?.secret || "", code);
  if (step == null) return "That code didn't match. Try the newest one in your app.";
  // Each code works once, so one read over a shoulder is no use.
  return (await bump(env, "otp:" + step, DAY)) > 1 ? "That code was already used. Wait for the next one." : "";
}
// The owner's password, and the 6-digit code when two-step sign-in is on.
// null: not the owner's password. { ok: true }, or { ok: false, status, error, needCode } when it was right but isn't enough.
export async function checkOwner(env, request, password, code) {
  if (!(await passwordMatches(env, password))) return null;
  const settings = await ownerSettings(env), known = await knownDevice(env, request, settings.epoch);
  if (!known && (await siteFails(env)) >= SITE_MAX) return { ok: false, ...TOO_MANY };
  if (!twoStepOn(env, settings)) return { ok: true };
  if (!code) return { ok: false, status: 401, needCode: true, free: true, error: "Enter the 6-digit code from your authenticator app." };
  if (!known && (await bump(env, "otp", WINDOW)) > MAX_TRIES) return { ok: false, ...TOO_MANY };
  const why = await useCode(env, settings, code);
  if (why) return { ok: false, status: 401, needCode: true, error: why };
  if (!known) await clearTries(env, "otp");
  return { ok: true };
}
const siteFails = (env) => triesIn(env, "all", SITE_WINDOW);

// ---------- recent sign-ins ----------
// Kept for the owner's /security page: when, who, roughly where and what kind of device. No addresses are kept.
async function logTable(env) {
  return ensure(env, "CREATE TABLE IF NOT EXISTS login_log (at INTEGER NOT NULL, role TEXT NOT NULL, name TEXT, place TEXT, device TEXT)");
}
export function deviceName(ua) {
  const os = [[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Macintosh/, "Mac"], [/Windows/, "Windows"], [/CrOS/, "Chromebook"], [/Linux/, "Linux"]].find(([re]) => re.test(ua));
  const app = [[/Edg/, "Edge"], [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]].find(([re]) => re.test(ua));
  return [os?.[1], app?.[1]].filter(Boolean).join(", ") || "Unknown device";
}
export async function logSignIn(env, request, role, name) {
  if (!env.DB) return;
  const cf = request.cf || {}, DB = await logTable(env);
  await DB.prepare("INSERT INTO login_log (at, role, name, place, device) VALUES (?, ?, ?, ?, ?)")
    .bind(Date.now(), role, name || "", [cf.city, cf.region, cf.country].filter(Boolean).join(", ").slice(0, 80), deviceName(request.headers.get("user-agent") || "")).run();
  await DB.prepare("DELETE FROM login_log WHERE at < ?").bind(Date.now() - 90 * DAY).run();
  await tidyTries(env);
}
export const recentSignIns = async (env) =>
  (await (await logTable(env)).prepare("SELECT at, role, name, place, device FROM login_log ORDER BY at DESC LIMIT 25").all()).results;

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// Collection records live in a small D1 (SQLite) table: one row per binder.
export async function db(env) {
  return ensure(env, "CREATE TABLE IF NOT EXISTS docs (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated INTEGER)");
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
