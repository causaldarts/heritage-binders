// Owner-only auctions monitor.
// GET  /api/auctions            -> saved searches + live auctions for each, soonest ending first
// PUT  /api/auctions            -> save { searches, ntfyTopic }
// POST /api/auctions?test=1     -> send a test push to the saved ntfy topic
import { isOwner, json } from "../_lib/auth.js";
import { ebayProblem, getConfig, saveConfig, searchAuctions, soldUrl, push } from "../_lib/ebay.js";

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

export async function onRequestPost({ request, env }) {
  const bad = await guard(request, env); if (bad) return bad;
  const cfg = await getConfig(env);
  if (!cfg.ntfyTopic) return json({ error: "Save a phone alert topic first" }, 400);
  try {
    await push(cfg.ntfyTopic, { title: "Gavel & Glove test alert", message: "Auction alerts will arrive like this.", tags: "baseball" });
    return json({ ok: true });
  } catch (e) { return json({ error: e.message }, 502); }
}
