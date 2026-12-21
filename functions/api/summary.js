// How many cards are owned in each year's binder, in one request: { counts: { "2025": 164, ... } }.
// Counted inside the database in one query, so the binders themselves never have to be read.
import { json, db } from "../_lib/auth.js";

export async function onRequestGet({ env }) {
  const counts = {};
  const rows = (await (await db(env)).prepare(`SELECT k, (SELECT COUNT(*) FROM json_each(docs.v, '$.owned') AS o WHERE o.type = 'true') AS n
    FROM docs WHERE k = 'binder/collection' OR k LIKE 'binder/collection-____'`).all()).results;
  for (const r of rows) {
    const y = r.k === "binder/collection" ? 2026 : +r.k.slice(-4);
    if (y >= 2001 && y <= 2026) counts[y] = r.n;
  }
  return json({ counts });
}
