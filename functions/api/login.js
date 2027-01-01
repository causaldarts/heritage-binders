// POST /api/login {password}               -> owner sign-in (binders, Auction Watch, Consignments)
// POST /api/login {password, friends: true} -> also accepts a friend's sign-in code (Auction Watch + their own cards)
//                                              or an Auction Watch guest code (Auction Watch only)
// With two-step sign-in on, the owner's password alone gets { needCode: true }; send it again with {code: "123456"}.
// site/login.js does that for every sign-in box.
import { makeToken, json, friendByCode, makeFriendToken, guestByCode, makeGuestToken, startTry, failedTry, checkOwner, deviceCookie, logSignIn, SHARED_GUEST } from "../_lib/auth.js";

export async function onRequestPost({ request, env }) {
  if (!env.ADMIN_PASSWORD) return json({ error: "ADMIN_PASSWORD is not set on this site" }, 500);
  let body = {};
  try { body = (await request.json()) || {}; } catch {}
  const given = String(body.password || "").slice(0, 300);
  const attempt = await startTry(env, request);
  if (!attempt) return json({ error: "Too many tries. Wait 15 minutes and try again." }, 429);

  const owner = await checkOwner(env, request, given, body.code);
  if (owner?.ok) {
    await attempt.passed();
    await logSignIn(env, request, "owner", "");
    const res = json({ token: await makeToken(env), role: "owner" });
    res.headers.append("set-cookie", await deviceCookie(env));
    return res;
  }
  if (owner) {
    if (owner.free) await attempt.undo(); else await failedTry(env);
    return json({ error: owner.error, needCode: owner.needCode }, owner.status);
  }
  if (body.friends) {
    // A good code hands back this one try, not the earlier ones: otherwise a guest could keep guessing the
    // owner's password and sign in now and then to start the count over.
    const f = await friendByCode(env, given);
    if (f) { await attempt.undo(); await logSignIn(env, request, "friend", f.name); return json({ token: await makeFriendToken(env, f), role: "friend", name: f.name }); }
    const g = await guestByCode(env, given);
    if (g) { await attempt.undo(); await logSignIn(env, request, "guest", g.name); return json({ token: await makeGuestToken(env, g), role: "guest", name: g.id === SHARED_GUEST ? "" : g.name }); }
  }
  await failedTry(env);
  return json({ error: body.friends ? "That code doesn't work. Check it with whoever gave it to you." : "wrong password" }, 401);
}
