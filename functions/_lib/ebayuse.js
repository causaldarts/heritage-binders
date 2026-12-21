// eBay gives the site 5,000 Browse calls a day, shared by Auction Watch, For Sale and the consignment sync.
// Auction Watch and /grade stop at 4,000 so one busy (or stolen) sign-in can't take the other pages down:
// 1,000 a day for a friend or guest (300-odd searches), 2,000 for the shared code, 3,000 for the owner. Counts are estimates per request.
import { SHARED_GUEST } from "./auth.js";
import { giveBack, take } from "./guard.js";
import { whoKey } from "./compsniper.js";

export const EBAY_SITE_DAILY = 4000;
const PERSON = { owner: 3000, friend: 1000, guest: 1000 }, SHARED = 2000;
export const SEARCH = 3, SLEEPERS = 9, COMPS = 2, ONE = 1;   // calls each kind of request makes, about

export async function useEbay(env, who, calls) {
  const key = whoKey(who);
  let ok = await take(env, "ebay", key, who.id === SHARED_GUEST ? SHARED : PERSON[who.role], calls);
  if (ok && !(await take(env, "ebay", "site", EBAY_SITE_DAILY, calls))) { await giveBack(env, "ebay", key, calls); ok = false; }
  if (ok) return;
  const err = new Error("That's all the eBay searches for today. They're back after midnight Central.");
  err.status = 429; throw err;
}
