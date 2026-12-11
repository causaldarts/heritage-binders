// Auction Watch: live eBay listings from the filter boxes. Open to the owner and to signed-in friends.
// GET /api/auctions?find=1&player=&team=&sport=&graded=&rookie=&auto=&kw=&exclude=&type=&sort=&max=&offset= -> one search
// GET /api/auctions?aspects=1&q=..&filters={json} -> eBay item specifics and common values (team list)
// GET /api/auctions?comps=<itemId> -> same card across all parallels: live asks + sold links
import { whoIs, json } from "../_lib/auth.js";
import { compsFor } from "../_lib/comps.js";
import { ebayProblem, getAspects, searchBoxes } from "../_lib/ebay.js";

export async function onRequestGet({ request, env }) {
  const problem = ebayProblem(env);
  if (problem) return json({ error: problem }, 500);
  if (!(await whoIs(request, env))) return json({ error: "sign in first" }, 401);
  const url = new URL(request.url);
  try {
    if (url.searchParams.get("comps")) return json(await compsFor(env, url.searchParams.get("comps")));
    if (url.searchParams.get("aspects")) {
      let filters = {}; try { filters = JSON.parse(url.searchParams.get("filters") || "{}"); } catch {}
      return json({ aspects: await getAspects(env, url.searchParams.get("q") || "", filters) });
    }
    if (url.searchParams.get("find")) return json(await searchBoxes(env, Object.fromEntries(url.searchParams)));
  } catch (e) { return json({ error: e.message }, 502); }
  return json({ error: "unknown request" }, 400);
}
