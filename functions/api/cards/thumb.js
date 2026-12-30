// Small picture for the /cards grid: /api/cards/thumb?id=<card id>. Like /_blob, the long random id is what keeps it private.
import { cardsDb } from "./index.js";

export async function onRequestGet({ request, env }) {
  const id = new URL(request.url).searchParams.get("id") || "";
  const row = env.DB && /^[0-9a-f]{32}$/.test(id) ? await (await cardsDb(env)).prepare("SELECT thumb FROM card_photos WHERE id = ?").bind(id).first() : null;
  if (!row?.thumb) return new Response("not found", { status: 404 });
  return new Response(Uint8Array.from(atob(row.thumb), (c) => c.charCodeAt(0)), { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, immutable" } });
}
