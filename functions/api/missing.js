// Public: every card still missing from the binders that have been started, in one answer for /wants.
// GET /api/missing -> { sets: [{ y, total, teams, miss: [[number, player, team index, SP, RC], ...] }] }, newest first.
import { json, db } from "../_lib/auth.js";
import { checklist } from "../_lib/heritage.js";

const yearOf = (k) => (k === "binder/collection" ? 2026 : +k.slice(-4));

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
