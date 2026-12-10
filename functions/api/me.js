// Who is signed in: { role: "owner" } or { role: "friend", name }.
import { whoIs, json } from "../_lib/auth.js";
export async function onRequestGet({ request, env }) {
  const w = await whoIs(request, env);
  if (!w) return json({ owner: false }, 401);
  return json(w.role === "owner" ? { role: "owner", owner: true } : { role: "friend", name: w.name, owner: false });
}
