// Owner-only: guest codes, for friends who don't consign. A guest code opens /auctions and /grade only.
// The one with shared: true is a single code to hand to anyone; it is made the first time this is opened.
// GET  /api/guests                      -> { guests: [{ id, name, login, created, shared }] }
// POST /api/guests {action: "add", name} | {action: "reset", id} | {action: "remove", id}
import { isOwner, json, guestDb, SHARED_GUEST } from "../_lib/auth.js";
import { newId, newLogin } from "../_lib/consign.js";

async function list(DB) {
  const read = async () => (await DB.prepare("SELECT id, name, login, created FROM aw_guests ORDER BY id = ? DESC, name COLLATE NOCASE").bind(SHARED_GUEST).all()).results;
  let rows = await read();
  if (!rows.some((g) => g.id === SHARED_GUEST)) {
    await DB.prepare("INSERT INTO aw_guests (id, name, login, created) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING").bind(SHARED_GUEST, "Friends without consignment", newLogin(), Date.now()).run();
    rows = await read();
  }
  return { guests: rows.map((g) => ({ ...g, shared: g.id === SHARED_GUEST })) };
}
export async function onRequestGet({ request, env }) {
  if (!env.DB) return json({ error: "Site setup is missing: DB (D1 database binding)" }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  return json(await list(await guestDb(env)));
}
export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: "Site setup is missing: DB (D1 database binding)" }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  const DB = await guestDb(env);
  let b = {}; try { b = (await request.json()) || {}; } catch {}
  if (b.action === "add") {
    const name = String(b.name || "").trim().slice(0, 60);
    if (!name) return json({ error: "Type their name" }, 400);
    await DB.prepare("INSERT INTO aw_guests (id, name, login, created) VALUES (?, ?, ?, ?)").bind(newId(), name, newLogin(), Date.now()).run();
  } else if (b.action === "reset") {
    await DB.prepare("UPDATE aw_guests SET login = ? WHERE id = ?").bind(newLogin(), String(b.id || "")).run();
  } else if (b.action === "remove") {
    await DB.prepare("DELETE FROM aw_guests WHERE id = ?").bind(String(b.id || "")).run();
  } else return json({ error: "unknown action" }, 400);
  return json(await list(DB));
}
