// Owner-only: the /security page.
// GET  /api/security -> paid lookups used today and this month, eBay calls, recent sign-ins, failed tries, two-step status
// POST /api/security { action, password, code? }. Every action asks for the password again (and the 6-digit code when
//   two-step sign-in is on), so a stolen sign-in can't raise the limit or lock the owner out:
//   "check"     -> nothing changes; confirms the password
//   "more"      -> 100 more paid requests today
//   "signout"   -> ends every owner sign-in, returns a new one for this device
//   "otp-start" -> { secret, uri } to add to an authenticator app; not on yet
//   "otp-on"    -> { newCode } from the app turns it on
//   "otp-off"   -> turns it off
import { isOwner, json, checkOwner, startTry, failedTry, ownerSettings, saveOwnerSettings, twoStepOn, useCode, makeToken, deviceCookie, recentSignIns, DAY } from "../_lib/auth.js";
import { today, triesIn, useSince, used, take } from "../_lib/guard.js";
import { siteLimit, siteDaily, dailyLimit } from "../_lib/compsniper.js";
import { EBAY_SITE_DAILY } from "../_lib/ebayuse.js";
import { newSecret } from "../_lib/totp.js";

const MORE = 100;

async function names(env) {
  const out = { owner: "You" };
  for (const [table, p] of [["cs_friends", "f:"], ["aw_guests", "g:"]]) {
    try { for (const r of (await env.DB.prepare("SELECT id, name FROM " + table).all()).results) out[p + r.id] = r.name; } catch {}   // table not made yet
  }
  return out;
}
async function status(env) {
  const day = today(), month = day.slice(0, 8) + "01";
  const [settings, limit, cs, look, ebay, signIns, fails, who] = await Promise.all([ownerSettings(env), siteLimit(env), useSince(env, "cs", month),
    useSince(env, "look", day), used(env, "ebay", "site"), recentSignIns(env), triesIn(env, "day", DAY), names(env)]);
  return {
    lookups: { today: cs.find((r) => r.day === day)?.n || 0, limit, usual: siteDaily(env), month: cs.reduce((s, r) => s + r.n, 0), perFriend: dailyLimit(env),
      people: look.map((r) => ({ name: who[r.who] || "Removed", n: r.n })) },
    ebay: { today: ebay, limit: EBAY_SITE_DAILY },
    signIns, fails, twoStep: twoStepOn(env, settings), more: MORE,
  };
}

export async function onRequestGet({ request, env }) {
  if (!env.DB) return json({ error: "Site setup is missing: DB (D1 database binding)" }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  return json(await status(env));
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: "Site setup is missing: DB (D1 database binding)" }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  let b = {}; try { b = (await request.json()) || {}; } catch {}
  if (!Object.hasOwn(ACTIONS, b.action)) return json({ error: "unknown action" }, 400);

  const attempt = await startTry(env, request);
  if (!attempt) return json({ error: "Too many tries. Wait 15 minutes and try again." }, 429);
  const ok = await checkOwner(env, request, String(b.password || "").slice(0, 300), b.code);
  // 403, not 401: the pages take 401 to mean the sign-in itself has ended.
  if (!ok?.ok) {
    if (ok?.free) await attempt.undo(); else await failedTry(env);
    return json({ error: ok?.error || "That password didn't work.", needCode: ok?.needCode }, ok?.status === 429 ? 429 : 403);
  }
  await attempt.passed();
  try {
    const { cookie, ...out } = (await ACTIONS[b.action](env, b)) || {};
    const res = json({ ...out, ...(await status(env)) });
    if (cookie) res.headers.append("set-cookie", cookie);
    return res;
  } catch (e) { return json({ error: e.message }, 400); }
}

const ACTIONS = {
  async check() {},
  async more(env) { await take(env, "cs-extra", "site", 1e6, MORE); },
  async signout(env) {
    const s = await ownerSettings(env);
    await saveOwnerSettings(env, { ...s, epoch: (s.epoch || 0) + 1 });
    return { token: await makeToken(env), cookie: await deviceCookie(env) };
  },
  async "otp-start"(env) {
    const s = await ownerSettings(env);
    if (s.otp?.on) throw new Error("Two-step sign-in is already on.");
    const secret = newSecret();
    await saveOwnerSettings(env, { ...s, otp: { secret, on: false } });
    return { secret, uri: "otpauth://totp/Gavel%20%26%20Glove:Owner?secret=" + secret + "&issuer=Gavel%20%26%20Glove" };
  },
  async "otp-on"(env, b) {
    const s = await ownerSettings(env);
    if (!s.otp?.secret) throw new Error("Start again: there's no code to confirm.");
    const why = await useCode(env, s, b.newCode);
    if (why) throw new Error(why);
    await saveOwnerSettings(env, { ...s, otp: { ...s.otp, on: true } });
  },
  async "otp-off"(env) { const { otp, ...s } = await ownerSettings(env); await saveOwnerSettings(env, s); },
};
