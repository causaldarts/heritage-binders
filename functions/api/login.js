// POST /api/login {password}               -> owner sign-in (binders, Auction Watch, Consignments)
// POST /api/login {password, friends: true} -> also accepts a friend's sign-in code (Auction Watch + their own cards)
//                                              or an Auction Watch guest code (Auction Watch only)
import { passwordMatches, makeToken, json, friendByCode, makeFriendToken, guestByCode, makeGuestToken, lockedOut, noteFail, clearFails } from "../_lib/auth.js";
export async function onRequestPost({ request, env }) {
  if (!env.ADMIN_PASSWORD) return json({ error: "ADMIN_PASSWORD is not set on this site" }, 500);
  let body = {};
  try { body = (await request.json()) || {}; } catch {}
  const given = String(body.password || "");
  if (await lockedOut(env, request)) return json({ error: "Too many tries. Wait 15 minutes and try again." }, 429);
  if (await passwordMatches(env, given)) {
    await clearFails(env, request);
    return json({ token: await makeToken(env), role: "owner" });
  }
  if (body.friends) {
    const f = await friendByCode(env, given);
    if (f) { await clearFails(env, request); return json({ token: await makeFriendToken(env, f), role: "friend", name: f.name }); }
    const g = await guestByCode(env, given);
    if (g) { await clearFails(env, request); return json({ token: await makeGuestToken(env, g), role: "guest", name: g.name }); }
  }
  await noteFail(env, request);
  await new Promise((r) => setTimeout(r, 800));   // slows down guessing
  return json({ error: body.friends ? "That code doesn't work. Check it with Nolan." : "wrong password" }, 401);
}
