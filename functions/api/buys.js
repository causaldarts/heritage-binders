// CollX order confirmations, sent by the script in the owner's Gmail (made on /collection, "Connect CollX").
// POST { key, mails: [{ html, at }] }. The key only lets a purchase be added here; it opens nothing else.
import { json, getDoc, putDoc, same } from "../_lib/auth.js";
import { MAIL, readCollx, saveBuys } from "../_lib/buys.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: "Site setup is missing: DB (D1 database binding)" }, 500);
  const body = await request.text();
  if (body.length > 1e6) return json({ error: "too big" }, 413);
  let b; try { b = JSON.parse(body); } catch { return json({ error: "not allowed" }, 400); }
  const doc = await getDoc(env, MAIL);
  if (!doc?.key || !same(String(b?.key || ""), doc.key)) return json({ error: "This script's key is out of date. Get a new script on the collection page." }, 401);
  const now = Date.now(), day = (v) => (Number.isFinite(v) && v > 0 && v <= now ? Math.round(v) : now), L = [];
  // One that can't be read is reported, so the script doesn't count it as sent.
  const unread = [];
  for (const [i, m] of (Array.isArray(b.mails) ? b.mails : []).slice(0, 10).entries()) { const r = readCollx(m?.html, day(m?.at)); if (r.length) L.push(...r); else unread.push(i); }
  await saveBuys(env, L);
  await putDoc(env, MAIL, { ...doc, at: now, last: L.length ? now : doc.last || null });
  return json({ ok: true, cards: L.length, unread });
}
