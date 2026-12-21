// Who is signed in: { role: "owner" }, { role: "friend", name } or { role: "guest", name } (Auction Watch only).
import { whoIs, json, deviceCookie } from "../_lib/auth.js";
export async function onRequestGet({ request, env }) {
  const w = await whoIs(request, env);
  if (!w) return json({ owner: false }, 401);
  if (w.role !== "owner") return json({ role: w.role, name: w.name, owner: false });
  // Devices signed in before the "known device" cookie existed get it here.
  const res = json({ role: "owner", owner: true });
  if (!/(^|; )gg_owner_device=/.test(request.headers.get("cookie") || "")) res.headers.append("set-cookie", await deviceCookie(env));
  return res;
}
