// CompSniper (api.compsniper.com): sold eBay comps, PSA prices by grade and PSA population.
// The key is the Cloudflare secret COMPSNIPER_API_KEY and is only ever sent from the server.
// Failed requests aren't charged; each answered call counts against the plan (free: 100 a month).
import { giveBack, take, used } from "./guard.js";

export const CS = "https://api.compsniper.com/v1";

export async function cs(env, path, params) {
  const url = CS + path + "?" + new URLSearchParams(params);
  for (let tries = 0; ; tries++) {
    const r = await fetch(url, { headers: { authorization: "Bearer " + env.COMPSNIPER_API_KEY, accept: "application/json" } });
    // Busy: wait as asked, once, if it's a short wait. Failed requests aren't charged.
    if ((r.status === 429 || r.status === 503) && tries === 0) {
      const wait = +r.headers.get("retry-after") || 2;
      const body = await r.clone().json().catch(() => ({}));
      if (wait <= 5 && body.code !== "quota_exceeded") { await new Promise((ok) => setTimeout(ok, wait * 1000)); continue; }
    }
    const j = await r.json().catch(() => ({}));
    if (r.status === 404) return null;
    if (r.ok) {                                      // an answered request: charged by CompSniper
      if (env._csMeter) env._csMeter.n += 1;         // so the lookup counts against the person's day
      await take(env, "cs", "site", 1e9);            // and shows on /security
    }
    if (!r.ok) {
      const why = j.code === "quota_exceeded" ? "this month's CompSniper requests are used up" : j.error || "";
      throw new Error("CompSniper said no (" + r.status + ")" + (why ? ": " + why : ""));
    }
    return j;
  }
}
export const gradeNum = (g) => { const m = String(g ?? "").match(/(\d+(?:\.5)?)(?!.*\d)/); return m ? +m[1] : null; };
export const listOf = (j) => (j && (j.items || j.listings || j.results || j.sales)) || [];
export const tidy = (t) => String(t || "").toLowerCase().replace(/\b[a-z]/g, (m) => m.toUpperCase());   // PSA writes in capitals
export const csCard = (c, specId) => ({
  id: String(specId || c?.specId || ""),
  name: [tidy(c?.subject), c?.cardNumber && "#" + String(c.cardNumber).replace(/^#/, ""), c?.variety && tidy(c.variety)].filter(Boolean).join(" "),
  set: [c?.year, tidy(c?.setName || c?.brand)].filter(Boolean).join(" "),
  url: /^https:\/\/www\.psacard\.com\//.test(c?.populationUrl || "") ? c.populationUrl : "",
});

// ---------- daily limits (Nolan, 2026-12-21) ----------
// Owner: no limit. A consignment friend: COMPSNIPER_FRIEND_DAILY lookups (50) each. Guests: COMPSNIPER_GUEST_DAILY
// (100) in one pool shared by everyone on every guest code. Days turn over at midnight Central.
// A lookup is one press of Comps, Look up or "Go deeper" that reached CompSniper; saved answers cost nothing and
// don't count. A quick lookup is 1 CompSniper request, a deep one 2.
const wholeNumber = (v, d) => Math.max(0, parseInt(v || d, 10) || 0);
export const GUESTS = "g:all";
export const whoKey = (who) => (who.role === "owner" ? "owner" : who.role === "guest" ? GUESTS : "f:" + who.id);
export const friendDaily = (env) => wholeNumber(env.COMPSNIPER_FRIEND_DAILY, "50");
export const guestDaily = (env) => wholeNumber(env.COMPSNIPER_GUEST_DAILY, "100");
const limitFor = (env, who) => (who.role === "owner" ? null : who.role === "guest" ? guestDaily(env) : friendDaily(env));
export async function usage(env, who) {
  const n = await used(env, "look", whoKey(who)), limit = limitFor(env, who);
  return { used: n, limit, left: limit == null ? null : Math.max(0, limit - n) };
}
// Runs fn with a metered copy of env, refusing first when there are no lookups left today. The lookup is
// taken before fn runs and handed back if nothing was charged.
export async function metered(env, who, fn) {
  const key = whoKey(who);
  if (!(await take(env, "look", key, limitFor(env, who) ?? 1e9))) {
    const u = await usage(env, who);
    const err = new Error((who.role === "guest" ? `Everyone with a guest code shares ${u.limit} sold-price lookups a day, and today's are used.`
      : `You've used today's ${u.limit} sold-price lookups.`) + " They reset at midnight Central.");
    err.status = 429; err.usage = u; throw err;
  }
  const e = Object.create(env);
  e._csMeter = { n: 0 };
  try { return await fn(e); }
  finally { if (!e._csMeter.n) await giveBack(env, "look", key); }
}
