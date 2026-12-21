// CompSniper (api.compsniper.com): sold eBay comps, PSA prices by grade and PSA population.
// The key is the Cloudflare secret COMPSNIPER_API_KEY and is only ever sent from the server.
// Failed requests aren't charged; each answered call counts against the plan (free: 100 a month).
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
