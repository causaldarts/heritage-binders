// eBay gives the site 5,000 Browse calls a day, shared by Auction Watch, For Sale and the consignment sync.
// Friends and guests together stop at 3,000 so a busy (or stolen) code can't take the rest of the site down:
// 1,000 a day for each friend (300-odd searches) and 2,000 shared by all guest codes. The owner has no limit here.
// Counts are estimates per request.
import { giveBack, take } from "./guard.js";
import { whoKey } from "./compsniper.js";

const ALL = 3000, FRIEND = 1000, GUESTS = 2000;
export const SEARCH = 3, SLEEPERS = 9, COMPS = 2, ONE = 1;   // calls each kind of request makes, about

export async function useEbay(env, who, calls) {
  if (who.role === "owner") return;
  const key = whoKey(who);
  let ok = await take(env, "ebay", key, who.role === "guest" ? GUESTS : FRIEND, calls);
  if (ok && !(await take(env, "ebay", "site", ALL, calls))) { await giveBack(env, "ebay", key, calls); ok = false; }
  if (ok) return;
  const err = new Error("That's all the eBay searches for today. They're back after midnight Central.");
  err.status = 429; throw err;
}
