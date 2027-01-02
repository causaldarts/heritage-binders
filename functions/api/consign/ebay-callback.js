// eBay sends the browser back here after the sign-in. Set this page's full address
// (https://<your site>/api/consign/ebay-callback) as the "auth accepted URL" of your RuName on developer.ebay.com.
import { stateMode, stateOk, finishSignIn, sync } from "../../_lib/consign.js";

const back = (q) => new Response(null, { status: 302, headers: { location: "/consign?" + q, "cache-control": "no-store" } });

export async function onRequestGet({ request, env, waitUntil }) {
  const p = new URL(request.url).searchParams;
  if (!(await stateOk(env, p.get("state")))) return back("ebay=expired");
  const mode = stateMode(p.get("state"));
  if (!p.get("code")) return back("ebay=" + (/scope/i.test(p.get("error") || "") ? "scope" : "declined"));
  try { await finishSignIn(env, p.get("code"), mode); }
  catch (e) { return back("ebay=failed&why=" + encodeURIComponent(e.message.slice(0, 200))); }
  waitUntil(sync(env));
  return back("ebay=connected");
}
