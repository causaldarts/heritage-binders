// One listing's details from eBay's Browse API (the site's app keys, no account sign-in). It replaces the Trading API's
// GetItem, which eBay switches off on or before 2027-06-30. Browse mostly covers live listings, so callers still ask GetItem
// about the ones it doesn't know, for as long as GetItem exists.
import { appToken, ebayGet, ebayProblem } from "./ebay.js";

const spec = (it, re) => ((it.localizedAspects || []).find((a) => re.test(a.name || "")) || {}).value || "";
// "A, B" is two players; "Ken Griffey, Jr." is one.
const several = (v) => /[|;,]/.test(v.replace(/,\s*(jr|sr|ii|iii|iv)\b\.?/gi, ""));

// The same facts readItem (buys.js) takes from GetItem. qty is null when eBay only says "more than 10".
export function fromBrowse(it) {
  const a = it.estimatedAvailabilities?.[0] || {}, player = String(spec(it, /^player/i)).trim();
  return { title: String(it.title || ""), cat: String(it.categoryPath || "").split("|").join(":") || "?", sport: String(spec(it, /^sport$/i)).trim().slice(0, 40),
    qty: a.estimatedAvailableQuantity != null ? Math.max(1, +a.estimatedAvailableQuantity || 1) : a.availabilityThreshold != null ? null : 1,
    player: player && !several(player) ? player.slice(0, 80) : "",
    pics: [it.image, ...(it.additionalImages || [])].map((x) => x?.imageUrl).filter(Boolean) };
}
// null = Browse doesn't know it (ended, or listed a moment ago), or the app keys aren't set.
export async function browseListing(env, id) {
  if (ebayProblem(env)) return null;
  try { return fromBrowse(await ebayGet(env, "/buy/browse/v1/item/get_item_by_legacy_id?legacy_item_id=" + String(id).replace(/\D/g, ""))); }
  catch { return null; }
}
// Call once before reading several side by side, so they share one app sign-in instead of each asking for its own.
export async function warmUp(env) { if (!ebayProblem(env)) await appToken(env).catch(() => {}); }
