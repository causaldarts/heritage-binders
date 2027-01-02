// Small picture for the lists on /collection: /api/cards/thumb?id=<photo id>. Like /_blob, the long random id is what keeps
// it private. A photo that has no small one is shown whole.
export async function onRequestGet({ request, env }) {
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!env.DB || !/^[0-9a-f]{32}$/.test(id)) return new Response("not found", { status: 404 });
  const row = await env.DB.prepare("SELECT data FROM owned_thumbs WHERE photo = ?").bind(id).first().catch(() => null);
  if (!row) return new Response(null, { status: 302, headers: { location: "/_blob/" + id, "cache-control": "private, max-age=3600" } });
  return new Response(Uint8Array.from(atob(row.data), (c) => c.charCodeAt(0)), { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, immutable" } });
}
