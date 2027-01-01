// Owner-only: start the one-time eBay sign-in that lets the tracker read your listings, sales and fees.
import { isOwner, json } from "../../_lib/auth.js";
import { ebaySetupProblem, makeState, authUrl } from "../../_lib/consign.js";

export async function onRequestGet({ request, env }) {
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  const problem = ebaySetupProblem(env);
  if (problem) return json({ error: problem }, 500);
  // ?mode= sell | old: a smaller set of permissions, for when eBay refuses the full one.
  const want = new URL(request.url).searchParams.get("mode"), mode = want === "old" ? "" : want === "sell" ? "sell" : "all";
  return json({ url: authUrl(env, await makeState(env, mode)) });
}
