// Called on a schedule (GitHub Actions, see .github/workflows/auction-alerts.yml).
// Pushes each watched auction to your phone once, when it is close to ending.
// Needs the ALERTS_KEY secret on the site, and the same value as the ALERTS_KEY repo secret.
import { json } from "../_lib/auth.js";
import { ebayProblem, runAlerts } from "../_lib/ebay.js";

function keyOk(request, env) {
  const given = request.headers.get("x-alerts-key") || "";
  const want = env.ALERTS_KEY || "";
  if (!want || given.length !== want.length) return false;
  let d = 0;
  for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ given.charCodeAt(i);
  return d === 0;
}

export async function onRequestPost({ request, env }) {
  if (!keyOk(request, env)) return json({ error: "not allowed" }, 401);
  const problem = ebayProblem(env);
  if (problem) return json({ error: problem }, 500);
  return json(await runAlerts(env));
}
