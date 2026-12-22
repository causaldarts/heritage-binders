// Public: every card still missing from the binders that have been started, in one answer for /wants.
// GET /api/missing -> { sets: [{ y, total, teams, miss: [[number, player, team index, SP, RC], ...] }] }, newest first.
import { json, db } from "../_lib/auth.js";

const yearOf = (k) => (k === "binder/collection" ? 2026 : +k.slice(-4));

// site/sets/<year>.js is one line of script that assigns a JSON object; a checklist only changes with a deploy.
export function parseSet(text) {
  const from = text.search(/\{"year":/);
  return JSON.parse(text.slice(from, text.lastIndexOf("}") + 1));
}
const sets = new Map();
async function checklist(env, request, y) {
  if (!sets.has(y)) {
    const r = await env.ASSETS.fetch(new URL("/sets/" + y + ".js", request.url));
    if (!r.ok) throw new Error("no checklist for " + y);
    const d = parseSet(await r.text());
    sets.set(y, { teams: d.teams, cards: d.cards.map((c) => c.slice(0, 5)) });
  }
  return sets.get(y);
}

export async function onRequestGet({ env, request }) {
  const rows = (await (await db(env)).prepare(`SELECT k, json_extract(v, '$.owned') AS owned
    FROM docs WHERE k = 'binder/collection' OR k LIKE 'binder/collection-____'`).all()).results;
  const out = await Promise.all(rows.map(async ({ k, owned }) => {
    const y = yearOf(k), have = JSON.parse(owned || "{}");
    if (!(y >= 2001 && y <= 2026) || !Object.values(have).includes(true)) return null;
    const { teams, cards } = await checklist(env, request, y);
    return { y, total: cards.length, teams, miss: cards.filter((c) => have[c[0]] !== true) };
  }));
  return json({ sets: out.filter((s) => s && s.miss.length).sort((a, b) => b.y - a.y) });
}
