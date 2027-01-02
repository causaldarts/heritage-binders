// Auction Watch: live eBay listings from the filter boxes. Open to the owner and to signed-in friends.
// GET /api/auctions?find=1&player=&team=&sport=&graded=&rookie=&auto=&set=&year=&parallel=&first=&grader=&kw=&exclude=&type=&sort=&max=&net=broad|narrow&offset=[&open=1] -> one search
// GET /api/auctions?sleepers=1&(same boxes) -> misspelled and mislabeled listings for the player(s), each tagged with why
// GET /api/auctions?aspects=1&q=..&filters={json} -> eBay item specifics and common values (team list)
// GET /api/auctions?comps=<itemId> -> same card across all parallels: live asks + sold links
// GET /api/auctions?sold=<itemId>[&deep=1] -> what the card sold for, by grade (CompSniper): quick = 1 request, deep = exact card + PSA pop
import { whoIs, json } from "../_lib/auth.js";
import { compsFor } from "../_lib/comps.js";
import { soldFor, soldProblem } from "../_lib/sold.js";
import { ebayProblemFor, getAspects, searchBoxes } from "../_lib/ebay.js";
import { sleeperSearch } from "../_lib/sleepers.js";
import { useEbay, SEARCH, SLEEPERS, COMPS, ONE } from "../_lib/ebayuse.js";

export async function onRequestGet({ request, env }) {
  const who = await whoIs(request, env);
  if (!who) return json({ error: "sign in first" }, 401);
  const problem = ebayProblemFor(env, who);
  if (problem) return json({ error: problem }, 500);
  const url = new URL(request.url);
  const players = Math.min(5, Math.max(1, (url.searchParams.get("player") || "").split(/[,;\n]+/).filter((x) => x.trim()).length));
  try {
    if (url.searchParams.get("sold")) {
      if (soldProblem(env)) return json({ error: soldProblem(env) }, 503);
      if (url.searchParams.get("deep") === "1" && who.role !== "owner") return json({ error: "Go deeper is for the owner only." }, 403);
      await useEbay(env, who, ONE);
      return json(await soldFor(env, url.searchParams.get("sold"), who, { deep: url.searchParams.get("deep") === "1" }));
    }
    if (url.searchParams.get("comps")) {
      await useEbay(env, who, COMPS);
      return json(await compsFor(env, url.searchParams.get("comps")));
    }
    if (url.searchParams.get("aspects")) {
      await useEbay(env, who, ONE);
      let filters = {}; try { filters = JSON.parse(url.searchParams.get("filters") || "{}"); } catch {}
      return json({ aspects: await getAspects(env, url.searchParams.get("q") || "", filters) });
    }
    if (url.searchParams.get("sleepers")) {
      await useEbay(env, who, SLEEPERS * Math.min(3, players));
      return json(await sleeperSearch(env, boxes(url)));
    }
    if (url.searchParams.get("find")) {
      // Opening the page (open=1) can use anyone's answer to the same search from the last 90 seconds.
      // Pressing Search always reads eBay, so bids in the last minutes are never old.
      const q = Object.fromEntries(url.searchParams), open = q.open === "1"; delete q.open;
      const key = "https://gavelandglove.com/_search?" + new URLSearchParams(Object.entries(q).sort());
      const shelf = globalThis.caches?.default;
      const hit = open && shelf ? await shelf.match(key).catch(() => null) : null;
      if (hit) return json(await hit.json());
      await useEbay(env, who, SEARCH * players);
      const found = { ...(await searchBoxes(env, q)), at: Date.now() };
      if (shelf) await shelf.put(key, new Response(JSON.stringify(found), { headers: { "content-type": "application/json", "cache-control": "max-age=90" } })).catch(() => {});
      return json(found);
    }
  } catch (e) { return json({ error: e.message, usage: e.usage }, e.status || 500); }
  return json({ error: "unknown request" }, 400);
}

// Just the filter boxes (no sleepers/find/offset), so the Sleepers cache key is stable.
const BOXES = ["player", "team", "sport", "kw", "set", "year", "parallel", "first", "grader", "exclude", "graded", "rookie", "auto", "type", "sort", "max", "net"];
const boxes = (url) => Object.fromEntries(BOXES.map((k) => [k, url.searchParams.get(k) || ""]));
