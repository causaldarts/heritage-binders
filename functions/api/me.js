// Who is signed in: { role: "owner" }, { role: "friend", name } or { role: "guest", name } (Auction Watch only).
import { whoIs, json } from "../_lib/auth.js";
export async function onRequestGet({ request, env }) {
  const w = await whoIs(request, env);
  if (!w) return json({ owner: false }, 401);
  return json(w.role === "owner" ? { role: "owner", owner: true } : { role: w.role, name: w.name, owner: false });
}
