// Serves an uploaded photo: /_blob/<id>
import { getPhoto } from "../_lib/photos.js";

export async function onRequestGet({ params, env }) {
  const id = String(params.id || "");
  const p = /^[\w-]{1,80}$/.test(id) ? await getPhoto(env, id) : null;
  if (!p) return new Response("not found", { status: 404 });
  return new Response(p.body, { headers: { "content-type": p.type, "cache-control": "public, max-age=31536000, immutable" } });
}
