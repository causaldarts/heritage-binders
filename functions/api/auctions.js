// Owner-only auctions monitor.
// GET  /api/auctions            -> saved searches + live auctions for each, soonest ending first
// GET  /api/auctions?aspects=1&q=..&filters={json} -> eBay item specifics and common values, for the editor
// GET  /api/auctions?comps=<itemId> -> same card across all parallels: live asks + sold links
// GET  /api/auctions?find=1&player=&team=&graded=&rookie=&auto=&kw=&exclude=&type=&sort=&max=&offset= -> one search
// GET  /api/auctions?feed=ending|new -> every saved search merged: auctions ending soon, or new listings
// PUT  /api/auctions            -> save { searches }
import { isOwner, json } from "../_lib/auth.js";
import { compsFor } from "../_lib/comps.js";
import { ebayProblem, getConfig, saveConfig, searchAuctions, soldUrl, getAspects, feed, searchBoxes } from "../_lib/ebay.js";

async function guard(request, env) {
  const problem = ebayProblem(env);
  if (problem) return json({ error: problem }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  return null;
}

export async function onRequestGet({ request, env }) {
  const bad = await guard(request, env); if (bad) return bad;
  const url = new URL(request.url);
  if (url.searchParams.get("comps")) {
    let live;
    try { live = await compsFor(env, url.searchParams.get("comps")); }
    catch (e) { return json({ error: e.message }, 502); }
    return json(live);
  }
  if (url.searchParams.get("aspects")) {
    let filters = {}; try { filters = JSON.parse(url.searchParams.get("filters") || "{}"); } catch {}
    try { return json({ aspects: await getAspects(env, url.searchParams.get("q") || "", filters) }); }
    catch (e) { return json({ error: e.message }, 502); }
  }
  if (url.searchParams.get("find")) {
    const f = Object.fromEntries(url.searchParams);
    try { return json(await searchBoxes(env, f)); }
    catch (e) { return json({ error: e.message }, 502); }
  }
  const mode = url.searchParams.get("feed");
  if (mode) {
    const cfg = await getConfig(env);
    const f = await feed(env, cfg.searches, mode === "new" ? "new" : "ending");
    return json({ ...cfg, ...f, checked: new Date().toISOString() });
  }
  const cfg = await getConfig(env);
  const results = await Promise.all(cfg.searches.map(async (s) => {
    try { return { id: s.id, sold: soldUrl(s), items: await searchAuctions(env, s) }; }
    catch (e) { return { id: s.id, sold: soldUrl(s), items: [], error: e.message }; }
  }));
  return json({ ...cfg, results, checked: new Date().toISOString() });
}

export async function onRequestPut({ request, env }) {
  const bad = await guard(request, env); if (bad) return bad;
  let body = {}; try { body = await request.json(); } catch {}
  return json(await saveConfig(env, body));
}
