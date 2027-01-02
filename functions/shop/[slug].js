// Pages to post and to be found by: /shop/jac-caglianone ("Jac Caglianone cards for sale"), /shop/2026-topps-heritage,
// and /shop/players, the list of them all. Built from the same saved eBay list as /shop, nothing stored.
import { onRequestGet as shop } from "../api/shop.js";
import { esc, page, saleTile } from "../_lib/page.js";
import { plain } from "../_lib/heritage.js";

const slugOf = (s) => plain(s).replace(/['’.]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const PARTICLE = /^(de|la|del|van|von|der|da|dos|st\.?)$/i, SUFFIX = /^(jr\.?|sr\.?|ii|iii|iv)$/i;
// Words that follow the card number but aren't somebody's name.
const NOT_NAME = /^(base|chrome|refractors?|mojo|prizm|blue|red|green|gold|silver|black|purple|orange|pink|yellow|aqua|auto|autographs?|rookie|insert|foil|the|sp|rc)$/i;
const NAME = /^\p{Lu}[\p{L}'’.-]*$/u;

// "2026 Topps Holiday #HC21 Jonathan Aranda Chrome" -> "Jonathan Aranda". "" when the title isn't built that way.
export function playerIn(title) {
  const w = ((/#[\w-]*\d[\w-]*\s+(.+)$|#[A-Z]+(?:-[A-Z]+)+\s+(.+)$/u.exec(title) || []).slice(1).find(Boolean) || "").split(/\s+/);
  if (w.length < 2 || !NAME.test(w[0]) || NOT_NAME.test(w[0])) return "";
  const out = [w[0]];
  let i = 1;
  while (i < w.length - 1 && PARTICLE.test(w[i])) out.push(w[i++]);
  if (!w[i] || !NAME.test(w[i]) || NOT_NAME.test(w[i])) return "";
  out.push(w[i++]);
  if (w[i] && SUFFIX.test(w[i])) out.push(w[i]);
  return out.join(" ");
}
// "2026 Topps Chrome Update #USC73 Mike Trout" -> "2026 Topps Chrome Update".
export const setIn = (title) => ((/^((?:19|20)\d\d(?:-\d\d)?\s+[^#]+?)\s+(?:- .*)?#/.exec(title) || [])[1] || "").split(" - ")[0].trim();

// -> { players, sets }: [{ slug, name, items }], most cards first. A player needs 2 cards and a set 4 to get a page.
export function groups(items) {
  const players = new Map(), sets = new Map(), add = (m, name, it) => { const k = name && slugOf(name); if (!k) return; if (!m.has(k)) m.set(k, { slug: k, name, items: new Set() }); m.get(k).items.add(it); };
  for (const it of items) { add(players, playerIn(it.title), it); add(sets, setIn(it.title), it); }
  // Titles written another way ("James Wood 2022 Bowman - ...") join a player found above.
  const byWord = new Map(); for (const p of players.values()) { const w = p.slug.split("-")[0]; byWord.has(w) ? byWord.get(w).push(p) : byWord.set(w, [p]); }
  for (const it of items) { const t = slugOf(it.title) + "-"; for (const w of new Set(t.split("-"))) for (const p of byWord.get(w) || []) if (("-" + t).includes("-" + p.slug + "-")) p.items.add(it); }
  const done = (m, least) => [...m.values()].map((g) => ({ ...g, items: [...g.items] })).filter((g) => g.items.length >= least).sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name));
  return { players: done(players, 2), sets: done(sets, 4) };
}
export const shopItems = async (ctx) => (await (await shop(ctx)).json()).items || [];

const CSS = `.names{list-style:none;margin:0;padding:0;columns:230px;column-gap:24px}.names li{break-inside:avoid;border-bottom:1px dotted var(--line-2)}
.names a{display:flex;justify-content:space-between;gap:10px;padding:9px 2px;text-decoration:none;font-weight:600}.names span{color:var(--muted);font-weight:400}`;
const links = (list) => `<ul class="names">${list.map((g) => `<li><a href="/shop/${g.slug}">${esc(g.name)}<span>${g.items.length}</span></a></li>`).join("")}</ul>`;

export async function onRequestGet(ctx) {
  const slug = String(ctx.params.slug).toLowerCase(), items = await shopItems(ctx), { players, sets } = groups(items);
  if (slug === "players") return page({
    title: "Cards for sale by player and set · Gavel & Glove", desc: "Every player and set with several cards in the Gavel & Glove shop right now.", path: "/shop/players", css: CSS, index: players.length > 0,
    body: `<p class="kick"><a href="/shop">For sale</a></p><h1>Shop by player</h1><p class="lead">Players with two or more cards listed right now, then the biggest sets. Everything else is on the <a href="/shop">full list</a>.</p>
<h2><span>Players</span></h2>${players.length ? links(players) : '<p class="note">The listings didn\'t load just now. Try again in a minute.</p>'}${sets.length ? `<h2><span>Sets</span></h2>${links(sets)}` : ""}`,
  });
  const g = players.find((p) => p.slug === slug) || sets.find((s) => s.slug === slug);
  // eBay didn't answer and nothing is saved: a passing fault, so a 503 keeps search engines from dropping the page.
  if (!items.length) return page({
    title: "For sale · Gavel & Glove", desc: "The listings didn't load just now.", path: "/shop", index: false, status: 503, maxAge: 0,
    body: `<h1>The listings didn't load</h1><p class="lead">Try again in a minute, or see everything in the <a href="https://www.ebay.com/str/mythicdugout" rel="noopener">eBay store</a>.</p>`,
  });
  if (!g) return page({
    title: "None listed right now · Gavel & Glove", desc: "Nothing listed for this page right now.", path: "/shop/" + slug.replace(/[^a-z0-9-]/g, ""), index: false, status: 404, maxAge: 60,
    body: `<p class="kick"><a href="/shop">For sale</a></p><h1>None listed right now</h1><p class="lead">Those cards have sold or come down. New ones go up often, so check back or look through the rest.</p>
<div class="row"><a class="btn" href="/shop">Everything for sale</a><a class="btn ghost" href="/shop/players">Shop by player</a></div>`,
  });
  const list = g.items.slice().sort((a, b) => (a.price ?? 0) - (b.price ?? 0)), set = !players.includes(g);
  const others = (set ? sets : players).filter((x) => x !== g).slice(0, 12);
  const from = list.find((i) => i.price > 0);
  return page({
    title: `${g.name} cards for sale · Gavel & Glove`,
    desc: `${list.length} ${g.name} cards for sale right now${from ? `, from $${from.price.toFixed(2)}` : ""}. Photos and prices, sold through our eBay store.`,
    path: "/shop/" + g.slug, css: CSS, image: list.at(-1).image || "",
    body: `<p class="kick"><a href="/shop">For sale</a></p><h1>${esc(g.name)} cards</h1><p class="lead">${list.length} listed right now, cheapest first. Each one opens its eBay listing.</p>
<ul class="sale">${list.map((i) => saleTile(i, i.title, i.auction ? "Auction" + (i.bids ? `, ${i.bids} bid${i.bids === 1 ? "" : "s"}` : "") : "")).join("")}</ul>
${others.length ? `<h2><span>${set ? "More sets" : "More players"}</span></h2>${links(others)}` : ""}<div class="row" style="margin-top:20px"><a class="btn" href="/shop">Everything for sale</a><a class="btn ghost" href="/shop/players">All players and sets</a></div>`,
  });
}
