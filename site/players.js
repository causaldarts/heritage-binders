// What /player, /today and Auction Watch share: the owner's G&G score for a player, and what it makes a card for sale worth.
// The score itself comes from the ranker (ranker-math.js); parallels are priced with the collection's rates (collection-math.js).
import * as M from "./ranker-math.js?v=173402d7";
import * as C from "./collection-math.js?v=151114dd";

// The owner, or a friend or guest with a code. Friends and guests get the G&G score and nothing that is the owner's own:
// the server leaves the list, the owner's prices and the owner's cards out of its answers, and the pages don't ask for them.
const live = (key, at) => { try { const t = localStorage.getItem(key) || ""; return +t.split(".")[at] > Date.now() ? t : ""; } catch (e) { return ""; } };
const ownerToken = live("heritage-owner-token", 0);
export const owner = !!ownerToken, token = ownerToken || live("gg-friend-token", 2);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const usd = (n) => { if (n == null) return "–"; const a = Math.abs(n); return (n < 0 ? "-$" : "$") + (a >= 1000 ? Math.round(a).toLocaleString() : a.toFixed(2).replace(/\.00$/, "")); };
export class SignIn extends Error {}
export async function api(path, body) {
  let r;
  try { r = await fetch(path, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body && JSON.stringify(body), cache: "no-store" }); }
  catch (e) { throw new Error("Couldn't reach the site. Check your connection and try again."); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw new SignIn("Sign in again to keep going.");
  if (!r.ok) throw new Error(j.error || "That didn't work. Try again.");
  return j;
}

// The ranker's answer, with its players ready to be looked up by name or id. Friends' answers have no list and no prices.
export function ranker(j) {
  const setup = { ...j?.setup, list: j?.setup?.list || {} };
  return { ...C.readyRanker(j?.stats ? { ...j, setup } : null), setup, stats: j?.stats, list: setup.list, prices: j?.prices || {}, watch: j?.watch || {}, gg: M.ggWeights ? M.ggWeights(j?.weights) : true };
}
// The G&G score: what the owner's own model, at the weights set on /ranker, says a base 1st Bowman Chrome auto should sell for.
export const score = (p, rk) => M.view(p, rk.list[p.id], rk.prices[p.id], rk.gg);
// What every parallel is worth for one player, as the ranker shows it: [name, print run, [Bowman, Bowman Chrome, Bowman Draft]].
export const ladder = (p, rk) => C.ladder(score(p, rk).fair, p.b, rk.rates);
// What the G&G score makes one card worth, from its title: { p, value, label, times, first, graded }, or null when it can't say.
// first: the title says it's a 1st Bowman. graded: the card is in a slab, and the value is for a raw one.
const NOT_ONE = /\b(lots?|you pick|u pick|pick your|choose|complete set|team set|break|box|pack|reprint|custom|redemption|facsimile|digital)\b/i;
export function cardWorth(title, rk, player) {
  if (!rk?.ready || NOT_ONE.test(title)) return null;
  const m = C.modelValue({ title, player: player?.n, who: player?.id }, rk);
  if (m.value == null) return null;
  return { p: m.p, value: score(m.p, rk).fair * m.times, label: m.label, times: m.times, graded: m.graded, first: /\b1st\b|\bfirst bowman\b|\bb?cpa-?[a-z]/i.test(title) };
}
// The year of a card for sale: the one in its title, or else the year of the player's 1st Bowman auto when the ranker knows it.
export const cardYear = (title, p) => +(/\b(19[5-9]\d|20[0-4]\d)\b/.exec(title) || [])[1] || (p?.b > 0 ? p.b : 0);
// What a listing costs: the bid or price plus shipping. ship: how that reads beside the total; a cost that depends on the
// buyer's address is eBay's estimate for the middle of the country ("about"), and sometimes eBay gives none at all.
export const costOf = (it) => it.bid + (it.shipping || 0);
export const shipNote = (it) => it.shipping == null ? "plus shipping" : it.shipping === 0 ? "free shipping" : `${usd(it.bid)} + ${it.shipType === "CALCULATED" ? "about " : ""}${usd(it.shipping)} ship`;
// A listing against that value, shipping included. off: how far under, 0.25 is 25% under.
export function against(it, w) {
  const cost = costOf(it);
  return cost > 0 && w?.value > 0 ? { cost, off: 1 - cost / w.value } : null;
}
// The line Auction Watch and the player page show on a listing.
export function worthTag(it, w, link = true) {
  const a = against(it, w); if (!a) return "";
  const pct = Math.round(Math.abs(a.off) * 100), good = a.off >= 0.15 && !w.p.out;
  const said = pct < 3 ? "about the same" : a.off > 0 ? `${pct}% under${it.auction ? " so far" : ""}` : `${pct}% over`;
  const why = [w.p.out ? "not with a team" : "", it.shipping == null ? "before shipping" : "", w.label === "base" ? "" : `${w.label} at ${w.times}x base`, w.first ? "" : "if it's a 1st Bowman", w.graded ? "for a raw copy" : ""].filter(Boolean).join(", ");
  return `<span class="gg-worth${good ? " good" : ""}">G&amp;G <b>${usd(w.value)}</b> · ${said}${why ? ` <small>${esc(why)}</small>` : ""}${link ? ` <a href="/player?id=${w.p.id}">${esc(w.p.n)}</a>` : ""}</span>`;
}
export const WORTH_CSS = `.gg-worth{display:block;width:fit-content;margin-top:6px;padding:3px 8px;font-size:14px;border:1px solid #bfad86;background:#fffdf6;color:#1f2a44}.gg-worth.good{background:#e2eee5;border-color:#9dbba9;color:#234a37}.gg-worth small{opacity:.8}.gg-worth a{color:inherit}`;
export function left(endsAt) {
  const m = Math.floor((new Date(endsAt) - Date.now()) / 6e4);
  return m < 0 ? "ended" : m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.floor(m % 1440 / 60)}h left` : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m left` : `${m}m left`;
}
