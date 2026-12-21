// CompSniper (api.compsniper.com): sold eBay comps, PSA prices by grade and PSA population.
// The key is the Cloudflare secret COMPSNIPER_API_KEY and is only ever sent from the server.
// Failed requests aren't charged; each answered call counts against the plan (free: 100 a month).
import { getDoc, putDoc } from "./auth.js";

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
    if (r.ok && env._csMeter) env._csMeter.n += 1;   // an answered request: counts against the person's day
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

// ---------- daily limit per person ----------
// Everyone but the owner gets COMPSNIPER_DAILY_LIMIT lookups a day (default 20), counted per sign-in and
// reset at midnight Central. A lookup is one press of Comps, Look up or "Go deeper" that reached CompSniper;
// saved answers cost nothing and don't count. A quick lookup is 1 CompSniper request, a deep one 2.
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
export const whoKey = (who) => (who.role === "owner" ? "owner" : who.role[0] + ":" + who.id);
export const dailyLimit = (env) => Math.max(0, parseInt(env.COMPSNIPER_DAILY_LIMIT || "20", 10) || 0);
const useKey = (who) => "cs/use/" + today() + "/" + whoKey(who);
export async function usage(env, who) {
  const used = ((await getDoc(env, useKey(who))) || {}).n || 0;
  const limit = who.role === "owner" ? null : dailyLimit(env);
  return { used, limit, left: limit == null ? null : Math.max(0, limit - used) };
}
// Runs fn with a metered copy of env, refusing first when the person has no lookups left today.
export async function metered(env, who, fn) {
  const u = await usage(env, who);
  if (u.limit != null && u.left < 1) {
    const err = new Error(`You've used today's ${u.limit} sold-price lookups. They reset at midnight Central.`);
    err.status = 429; err.usage = u; throw err;
  }
  const e = Object.create(env);
  e._csMeter = { n: 0 };
  try { return await fn(e); }
  finally {
    if (e._csMeter.n) await putDoc(env, useKey(who), { n: u.used + 1, requests: (((await getDoc(env, useKey(who))) || {}).requests || 0) + e._csMeter.n, at: Date.now() });
  }
}
