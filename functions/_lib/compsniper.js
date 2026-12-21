// CompSniper (api.compsniper.com): sold eBay comps, PSA prices by grade and PSA population.
// The key is the Cloudflare secret COMPSNIPER_API_KEY and is only ever sent from the server.
// Failed requests aren't charged; each answered call counts against the plan (free: 100 a month).
import { SHARED_GUEST } from "./auth.js";
import { giveBack, take, used } from "./guard.js";

export const CS = "https://api.compsniper.com/v1";

// ---------- daily limit for the whole site ----------
// Every paid request, from anyone, comes out of COMPSNIPER_SITE_DAILY (default 200) a day, the owner's too, so a
// stolen sign-in can't run through the month's requests. The owner can allow more for the day on /security,
// which asks for the password again: a stolen sign-in alone can't raise it.
const wholeNumber = (v, d) => Math.max(0, parseInt(v || d, 10) || 0);
export const siteDaily = (env) => wholeNumber(env.COMPSNIPER_SITE_DAILY, "200");
export const siteLimit = async (env) => siteDaily(env) + (await used(env, "cs-extra", "site"));
async function reserve(env) {
  if (await take(env, "cs", "site", await siteLimit(env))) return;
  const err = new Error(env._csOwner ? "The site has reached today's safety limit for paid lookups. You can allow more on the Security page (/security)."
    : "Sold-price lookups are done for today. They're back after midnight Central.");
  err.status = 429; throw err;
}

export async function cs(env, path, params) {
  await reserve(env);
  let charged = true;                    // stays true if the connection drops: it may have been charged
  try {
    const r = await request(env, path, params);
    charged = r.charged;
    if (r.error) throw r.error;
    return r.body;
  } finally { if (!charged) await giveBack(env, "cs", "site"); }
}
async function request(env, path, params) {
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
    if (r.status === 404) return { charged: false, body: null };
    if (r.ok && env._csMeter) env._csMeter.n += 1;   // an answered request: counts against the person's day
    if (!r.ok) {
      const why = j.code === "quota_exceeded" ? "this month's CompSniper requests are used up" : j.error || "";
      return { charged: false, error: new Error("CompSniper said no (" + r.status + ")" + (why ? ": " + why : "")) };
    }
    return { charged: true, body: j };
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
// Inside the site-wide limit, everyone but the owner gets COMPSNIPER_DAILY_LIMIT lookups a day (default 20), counted per sign-in and
// reset at midnight Central. A lookup is one press of Comps, Look up or "Go deeper" that reached CompSniper;
// saved answers cost nothing and don't count. A quick lookup is 1 CompSniper request, a deep one 2.
export const whoKey = (who) => (who.role === "owner" ? "owner" : who.role[0] + ":" + who.id);
export const dailyLimit = (env) => wholeNumber(env.COMPSNIPER_DAILY_LIMIT, "20");
export async function usage(env, who) {
  const n = await used(env, "look", whoKey(who));
  const limit = who.role === "owner" ? null : dailyLimit(env);
  return { used: n, limit, left: limit == null ? null : Math.max(0, limit - n) };
}
// Runs fn with a metered copy of env, refusing first when the person has no lookups left today. The lookup is
// taken before fn runs and handed back if nothing was charged.
export async function metered(env, who, fn) {
  const owner = who.role === "owner", key = whoKey(who);
  if (!(await take(env, "look", key, owner ? 1e9 : dailyLimit(env)))) {
    const u = await usage(env, who);
    const err = new Error(who.id === SHARED_GUEST ? `Everyone on this code shares ${u.limit} sold-price lookups a day, and today's are used. They reset at midnight Central.`
      : `You've used today's ${u.limit} sold-price lookups. They reset at midnight Central.`);
    err.status = 429; err.usage = u; throw err;
  }
  const e = Object.create(env);
  e._csMeter = { n: 0 }; e._csOwner = owner;
  try { return await fn(e); }
  finally { if (!e._csMeter.n) await giveBack(env, "look", key); }
}
