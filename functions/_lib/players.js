// Is a "misspelled" name really somebody else? Jaison Chourio is a player, not a slip for Jackson Chourio.
// Asks MLB's public player search (majors and minors, no key) about every near-miss spelling at once.
import { nameTypos, norm } from "./typos.js";

const known = new Map();               // normalized name -> true/false, for this function instance
const key = (n) => norm(n).replace(/ (jr|sr|ii|iii|iv)$/, "");

// names: ["Jaison Chourio", ...] -> a Set of the ones that are real players (normalized). A failed check says none.
export async function realPlayers(names) {
  const all = [...new Set(names.map(key))].filter((n) => n.includes(" "));
  const ask = all.filter((n) => !known.has(n)).slice(0, 40);
  if (ask.length) {
    try {
      const r = await fetch("https://statsapi.mlb.com/api/v1/people/search?names=" + encodeURIComponent(ask.join(",")), { signal: AbortSignal.timeout(2500) });
      if (r.ok) {
        const got = new Set(((await r.json()).people || []).map((p) => key(p.fullName)));
        for (const n of ask) known.set(n, got.has(n));
        if (known.size > 2000) known.clear();
      }
    } catch {}
  }
  return new Set(all.filter((n) => known.get(n)));
}

// The name a title would hold if its "typos" were meant: "Jaison Chourio" for a Jackson Chourio search.
export function swapped(player, typos) {
  let n = norm(player);
  for (const t of typos) n = n.split(" ").map((w) => (w === t.right ? t.wrong : w)).join(" ");
  return key(n);
}
// Every such name in a list of titles, most common first.
export function nearNames(titles, player) {
  const n = new Map();
  for (const t of titles) { const ty = nameTypos(t, player); if (ty.length) { const k = swapped(player, ty); n.set(k, (n.get(k) || 0) + 1); } }
  return [...n].sort((a, b) => b[1] - a[1]).map(([k]) => k);
}
