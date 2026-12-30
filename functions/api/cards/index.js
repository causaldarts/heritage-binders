// The owner's card photo library (/cards): front and back photos, a name, where the card is kept, listed or not.
import { isOwner, json, setupProblem } from "../../_lib/auth.js";
import { ensure } from "../../_lib/guard.js";
import { PHOTO_TYPES, newId, putPhoto, deletePhoto } from "../../_lib/photos.js";
import { canRead, readCard } from "../../_lib/cardread.js";

const MAX_PHOTO = 4 * 1024 * 1024, MAX_THUMB = 60 * 1024, MAX_READ = 3 * 1024 * 1024;
export const cardsDb = (env) => ensure(env, `CREATE TABLE IF NOT EXISTS card_photos (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '',
  box TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'have', front TEXT NOT NULL, back TEXT, thumb TEXT, bytes INTEGER, added INTEGER NOT NULL)`);
const FIELDS = "id, title, box, status, front, back, bytes, added";
const clean = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const okId = (s) => /^[0-9a-f]{32}$/.test(s);
const photo = (f) => f && typeof f === "object" && PHOTO_TYPES.includes(f.type) && f.size > 0 && f.size <= MAX_PHOTO;

export async function onRequest({ request, env }) {
  const problem = setupProblem(env);
  if (problem) return json({ error: problem }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  const DB = await cardsDb(env), read = new URL(request.url).searchParams.get("read");
  const one = (id) => DB.prepare(`SELECT ${FIELDS} FROM card_photos WHERE id = ?`).bind(id).first();

  if (request.method === "GET") {
    return json({ cards: (await DB.prepare(`SELECT ${FIELDS} FROM card_photos ORDER BY added DESC, id`).all()).results, reader: canRead(env) });
  }

  // POST ?read=<card id>, body: base64 JPEG. Names the card, unless it was named in the meantime.
  if (request.method === "POST" && read !== null) {
    if (!canRead(env)) return json({ error: "The card reader isn't set up." }, 409);
    if (!okId(read) || !(await one(read))) return json({ error: "That card isn't here any more." }, 404);
    const b64 = await request.text();
    if (b64.length > MAX_READ || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return json({ error: "photos only" }, 415);
    let title;
    try { title = await readCard(env, b64); } catch (e) { return json({ error: e.message }, 502); }
    if (title) await DB.prepare("UPDATE card_photos SET title = ? WHERE id = ? AND title = ''").bind(title, read).run();
    return json({ card: await one(read) });
  }

  // POST multipart: front, back (optional), thumb, title, box.
  if (request.method === "POST") {
    let f;
    try { f = await request.formData(); } catch { return json({ error: "photos only" }, 415); }
    const front = f.get("front"), back = f.get("back"), thumb = String(f.get("thumb") || "");
    if (!photo(front) || (back && !photo(back))) return json({ error: "Each photo has to be a picture under 4 MB." }, 413);
    if (thumb.length > MAX_THUMB || !/^[A-Za-z0-9+/]*={0,2}$/.test(thumb)) return json({ error: "photos only" }, 415);
    const saved = [];
    try {
      for (const p of [front, back]) if (p) saved.push(await putPhoto(env, await p.arrayBuffer(), p.type));
      const id = newId();
      await DB.prepare("INSERT INTO card_photos (id, title, box, front, back, thumb, bytes, added) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, clean(f.get("title"), 120), clean(f.get("box"), 60), saved[0], saved[1] || null, thumb, front.size + (back ? back.size : 0), Date.now()).run();
      return json({ card: await one(id) });
    } catch (e) {
      await Promise.allSettled(saved.map((id) => deletePhoto(env, id)));       // no photos left behind without a card
      return json({ error: "Cloudflare didn't store that photo. If this keeps happening, today's free uploads or the free space may be used up." }, 507);
    }
  }

  // PATCH { ids, title?, box?, status? }   DELETE { ids }
  if (request.method === "PATCH" || request.method === "DELETE") {
    const b = await request.json().catch(() => ({}));
    const ids = Array.isArray(b.ids) ? b.ids.filter(okId).slice(0, 100) : [];
    if (!ids.length) return json({ error: "Pick a card first." }, 400);
    if (request.method === "DELETE") {
      for (const id of ids) {
        const c = await one(id);
        if (!c) continue;
        await DB.prepare("DELETE FROM card_photos WHERE id = ?").bind(id).run();
        for (const p of [c.front, c.back]) if (p) await deletePhoto(env, p);
      }
      return json({ ok: true });
    }
    const set = [], args = [];
    if (typeof b.title === "string") { set.push("title = ?"); args.push(clean(b.title, 120)); }
    if (typeof b.box === "string") { set.push("box = ?"); args.push(clean(b.box, 60)); }
    if (["have", "listed"].includes(b.status)) { set.push("status = ?"); args.push(b.status); }
    if (!set.length) return json({ error: "Nothing to change." }, 400);
    await DB.batch(ids.map((id) => DB.prepare(`UPDATE card_photos SET ${set.join(", ")} WHERE id = ?`).bind(...args, id)));
    return json({ ok: true });
  }
  return json({ error: "method" }, 405);
}
