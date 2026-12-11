// A friend's private view, only that friend's cards and payouts:
//   GET /api/consign/friend?l=<link code>        (their private link)
//   GET /api/consign/friend  + friend sign-in    (signed in with their code)
import { json, whoIs } from "../../_lib/auth.js";
import { friendView, syncIfStale, ebayStatus, acceptAgreement } from "../../_lib/consign.js";

export async function onRequestGet({ request, env, waitUntil }) {
  if (!env.DB) return json({ error: "not found" }, 404);
  const link = new URL(request.url).searchParams.get("l") || "";
  let v = null;
  if (link) {
    if (/^[\w-]{20,40}$/.test(link)) v = await friendView(env, { link });
  } else {
    const who = await whoIs(request, env);
    if (!who || who.role !== "friend") return json({ error: "sign in first" }, 401);
    v = await friendView(env, { id: who.id });
  }
  if (!v) { await new Promise((r) => setTimeout(r, 400)); return json({ error: "not found" }, 404); }
  const s = await ebayStatus(env);
  if (!s.setup && s.connected) waitUntil(syncIfStale(env, 10));   // keeps things fresh without making them wait
  return json(v);
}

// POST /api/consign/friend { l?: link, action: "agree", name } -> the friend accepts the consignment agreement.
export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: "not found" }, 404);
  let b = {}; try { b = await request.json(); } catch {}
  if (b.action !== "agree") return json({ error: "unknown action" }, 400);
  let who;
  if (b.l) {
    if (!/^[\w-]{20,40}$/.test(b.l)) return json({ error: "not found" }, 404);
    who = { link: b.l };
  } else {
    const w = await whoIs(request, env);
    if (!w || w.role !== "friend") return json({ error: "sign in first" }, 401);
    who = { id: w.id };
  }
  try {
    if (!(await acceptAgreement(env, who, b.name, b.l ? "link" : "signin"))) return json({ error: "not found" }, 404);
  } catch (e) { return json({ error: e.message }, 400); }
  return json(await friendView(env, who));
}
