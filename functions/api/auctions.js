// Owner-only auctions monitor.
// GET  /api/auctions            -> saved searches + live auctions for each, soonest ending first
// PUT  /api/auctions            -> save { searches }
import { isOwner, json } from "../_lib/auth.js";
import { ebayProblem, getConfig, saveConfig, searchAuctions, soldUrl } from "../_lib/ebay.js";

async function guard(request, env) {
  const problem = ebayProblem(env);
  if (problem) return json({ error: problem }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  return null;
}

export async function onRequestGet({ request, env }) {
  const bad = await guard(request, env); if (bad) return bad;
  const cfg = await getConfig(env);
  const results = await Promise.all(cfg.searches.map(async (s) => {
    try { return { id: s.id, sold: soldUrl(s.q), items: await searchAuctions(env, s) }; }
    catch (e) { return { id: s.id, sold: soldUrl(s.q), items: [], error: e.message }; }
  }));
  return json({ ...cfg, results, checked: new Date().toISOString() });
}

export async function onRequestPut({ request, env }) {
  const bad = await guard(request, env); if (bad) return bad;
  let body = {}; try { body = await request.json(); } catch {}
  return json(await saveConfig(env, body));
}
