// The owner's saved calculator entries (/grade) that don't belong to a card in the collection, so they're the same on every
// device. GET -> { saved }          POST { put: [entries], del: name } -> { saved }
// An answer about a card in the collection is kept on the card itself (action `graded` in api/owned).
import { isOwner, json, setupProblem, getDoc, putDoc } from "../_lib/auth.js";

const DOC = "grade/saved", MOST = 300;
const KEYS = ["buy", "raw", "p10", "p9", "p8", "gem", "nine", "tier", "cost", "ship", "fee", "want"];
const str = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export async function onRequest({ request, env }) {
  const problem = setupProblem(env);
  if (problem) return json({ error: problem }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  let saved = (await getDoc(env, DOC))?.saved || [];
  if (request.method === "GET") return json({ saved });
  if (request.method !== "POST") return json({ error: "not allowed" }, 405);
  const b = await request.json().catch(() => null);
  const put = (Array.isArray(b?.put) ? b.put : []).slice(0, MOST).filter((o) => o && str(o.card, 200)).map((o) => ({ card: str(o.card, 200), ...Object.fromEntries(KEYS.map((k) => [k, str(o[k], 12)])) }));
  const gone = new Set([...put.map((o) => o.card), str(b?.del, 200)]);
  saved = [...put, ...saved.filter((o) => !gone.has(o.card))].slice(0, MOST);
  await putDoc(env, DOC, { saved });
  return json({ saved });
}
