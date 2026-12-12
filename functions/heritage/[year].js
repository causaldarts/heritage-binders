// Share link for one binder: /heritage/2026. Link previews (Instagram, iMessage, Facebook) read this page's
// tags, which show that binder's progress; people are sent straight on to the binder itself (/heritage#y2026).
import { getDoc } from "../_lib/auth.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function setSize(env, request, y) {
  try {
    const r = await env.ASSETS.fetch(new URL("/sets/" + y + ".js", request.url));
    if (!r.ok) return 0;
    const t = await r.text();
    const m = /"cards":\[(.*?)\],"(port|land)"/s.exec(t);
    return m ? (m[1].match(/\[\d+,/g) || []).length : 0;
  } catch { return 0; }
}

async function notFound(env, request) {
  const r = await env.ASSETS.fetch(new URL("/404.html", request.url)).catch(() => null);
  return new Response(r && r.ok ? await r.text() : "Not found", { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
}

export async function onRequestGet({ params, env, request }) {
  const y = +params.year;
  if (!/^\d{4}$/.test(params.year) || y < 2001 || y > 2026) return notFound(env, request);
  const total = await setSize(env, request, y);
  if (!total) return Response.redirect(new URL("/heritage", request.url).toString(), 302);
  let have = 0;
  try {
    const d = await getDoc(env, y === 2026 ? "binder/collection" : "binder/collection-" + y);
    have = Object.values(d?.owned || {}).filter((v) => v === true).length;
  } catch {}
  const pct = Math.floor((100 * have) / total);
  const title = `${y} Topps Heritage binder · Gavel & Glove`;
  const desc = have ? `${have} of ${total} cards in the binder (${pct}%). Flip through it, card by card.` : `All ${total} cards of ${y} Topps Heritage, in a virtual binder.`;
  const target = "/heritage#y" + y, self = new URL("/heritage/" + y, request.url).toString();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:site_name" content="Gavel &amp; Glove">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(self)}">
<meta property="og:image" content="https://gavelandglove.com/brand/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="${esc(self)}">
<link rel="icon" href="/brand/favicon.svg" type="image/svg+xml">
<script>location.replace(${JSON.stringify(target)})</script>
<noscript><meta http-equiv="refresh" content="0;url=${esc(target)}"></noscript>
</head><body style="font-family:sans-serif;background:#f2e8d2;color:#1f3a5f;padding:40px;text-align:center">
<p><a href="${esc(target)}">Open the ${y} Topps Heritage binder</a></p></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });
}
