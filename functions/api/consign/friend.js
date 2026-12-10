// A friend's private view: GET /api/consign/friend?l=<link code>. Only that friend's cards and payouts.
import { json } from "../../_lib/auth.js";
import { friendView, syncIfStale, ebayStatus } from "../../_lib/consign.js";

export async function onRequestGet({ request, env, waitUntil }) {
  const link = new URL(request.url).searchParams.get("l") || "";
  if (!env.DB || !/^[\w-]{20,40}$/.test(link)) return json({ error: "not found" }, 404);
  const v = await friendView(env, link);
  if (!v) { await new Promise((r) => setTimeout(r, 400)); return json({ error: "not found" }, 404); }
  const s = await ebayStatus(env);
  if (!s.setup && s.connected) waitUntil(syncIfStale(env, 10));   // keeps things fresh without making them wait
  return json(v);
}
