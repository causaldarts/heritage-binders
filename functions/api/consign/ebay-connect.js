// Owner-only: start the one-time eBay sign-in that lets the tracker read your listings, sales and fees.
import { isOwner, json } from "../../_lib/auth.js";
import { ebaySetupProblem, makeState, authUrl } from "../../_lib/consign.js";

export async function onRequestGet({ request, env }) {
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  const problem = ebaySetupProblem(env);
  if (problem) return json({ error: problem }, 500);
  return json({ url: authUrl(env, await makeState(env)) });
}
