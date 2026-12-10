// Card photos from eBay, served through this site so eBay's image host can't block them
// (hotlink / referrer rules). Only eBay's image host is allowed, so this is not an open proxy.
export async function onRequestGet({ request }) {
  const u = new URL(request.url).searchParams.get("u") || "";
  let target;
  try { target = new URL(u); } catch { return new Response("bad url", { status: 400 }); }
  if (target.protocol !== "https:" || !/(^|\.)ebayimg\.com$/i.test(target.hostname)) return new Response("not allowed", { status: 403 });
  const r = await fetch(target.toString(), { headers: { accept: "image/*" }, cf: { cacheEverything: true, cacheTtl: 86400 } });
  const type = r.headers.get("content-type") || "";
  if (!r.ok || !type.startsWith("image/")) return new Response("no image", { status: 404 });
  return new Response(r.body, { headers: { "content-type": type, "cache-control": "public, max-age=86400" } });
}
