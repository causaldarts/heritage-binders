// The owner's card photo library (/cards): front and back photos, a name, where the card is kept, listed or not.
import { isOwner, json, setupProblem } from "../../_lib/auth.js";
import { ensure } from "../../_lib/guard.js";
import { PHOTO_TYPES, newId, putPhoto, deletePhoto } from "../../_lib/photos.js";
import { canRead, readCard } from "../../_lib/cardread.js";
import { matchCard } from "../../_lib/cardmatch.js";
import { ebayProblem } from "../../_lib/ebay.js";

const MAX_PHOTO = 4 * 1024 * 1024, MAX_THUMB = 60 * 1024, MAX_READ = 3 * 1024 * 1024;
// matches: eBay listings that look like the card (kept until its name is checked). checked: 1 the owner agreed with the
// name, 0 it's a suggestion, NULL never identified. grade: the last grade-or-skip answer, as JSON.
const ready = new WeakSet();
export async function cardsDb(env) {
  const DB = await ensure(env, `CREATE TABLE IF NOT EXISTS card_photos (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '',
  box TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'have', front TEXT NOT NULL, back TEXT, thumb TEXT, bytes INTEGER, added INTEGER NOT NULL)`);
  if (!ready.has(DB)) {
    for (const col of ["matches TEXT", "checked INTEGER", "grade TEXT"]) try { await DB.prepare("ALTER TABLE card_photos ADD COLUMN " + col).run(); } catch {}   // already there
    ready.add(DB);
  }
  return DB;
}
const FIELDS = "id, title, box, status, front, back, bytes, added, matches, checked, grade";
const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const out = (c) => c && { ...c, matches: parse(c.matches) || [], grade: parse(c.grade) };
const clean = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const okId = (s) => /^[0-9a-f]{32}$/.test(s);
const photo = (f) => f && typeof f === "object" && PHOTO_TYPES.includes(f.type) && f.size > 0 && f.size <= MAX_PHOTO;

export async function onRequest({ request, env }) {
  const problem = setupProblem(env);
  if (problem) return json({ error: problem }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  const DB = await cardsDb(env), params = new URL(request.url).searchParams, read = params.get("read"), match = params.get("match");
  const one = (id) => DB.prepare(`SELECT ${FIELDS} FROM card_photos WHERE id = ?`).bind(id).first();

  if (request.method === "GET") {
    return json({ cards: (await DB.prepare(`SELECT ${FIELDS} FROM card_photos ORDER BY added DESC, id`).all()).results.map(out), reader: canRead(env), matcher: !ebayProblem(env) });
  }

  // POST ?match=<card id>, body: the front as base64 JPEG. Looks it up on eBay by photo and suggests a name.
  // POST ?read=<card id>, body: front and back side by side. Claude reads it, with those listings as a hint.
  // Neither changes a name the owner typed or agreed with, unless it's asked to look again (&again=1).
  const id = match ?? read;
  if (request.method === "POST" && id !== null) {
    if (match !== null ? ebayProblem(env) : !canRead(env)) return json({ error: "That way of identifying cards isn't set up." }, 409);
    const c = okId(id) ? await one(id) : null;
    if (!c) return json({ error: "That card isn't here any more." }, 404);
    const b64 = await request.text();
    if (b64.length > MAX_READ || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return json({ error: "photos only" }, 415);
    const free = params.get("again") === "1" ? "" : " AND (title = '' OR checked = 0)";
    try {
      if (match !== null) {
        const m = await matchCard(env, b64);
        await DB.prepare(`UPDATE card_photos SET title = COALESCE(NULLIF(?, ''), title), matches = ?, checked = 0, grade = NULL WHERE id = ?${free}`).bind(m.title, JSON.stringify(m.matches), id).run();
      } else {
        const title = await readCard(env, b64, (parse(c.matches) || []).map((m) => m.title));
        if (title) await DB.prepare(`UPDATE card_photos SET title = ?, checked = 0, grade = NULL WHERE id = ?${free}`).bind(title, id).run();
      }
    } catch (e) { return json({ error: e.message }, 502); }
    return json({ card: out(await one(id)) });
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
      const card = newId();
      await DB.prepare("INSERT INTO card_photos (id, title, box, front, back, thumb, bytes, added) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(card, clean(f.get("title"), 120), clean(f.get("box"), 60), saved[0], saved[1] || null, thumb, front.size + (back ? back.size : 0), Date.now()).run();
      return json({ card: out(await one(card)) });
    } catch (e) {
      await Promise.allSettled(saved.map((id) => deletePhoto(env, id)));       // no photos left behind without a card
      return json({ error: "Cloudflare didn't store that photo. If this keeps happening, today's free uploads or the free space may be used up." }, 507);
    }
  }

  // PATCH { ids, title?, box?, status?, checked?, grade? }   DELETE { ids }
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
    if (typeof b.title === "string") { set.push("title = ?", "grade = NULL"); args.push(clean(b.title, 120)); }
    if (typeof b.title === "string" || b.checked === true) set.push("checked = 1", "matches = NULL");
    if (typeof b.box === "string") { set.push("box = ?"); args.push(clean(b.box, 60)); }
    if (["have", "listed"].includes(b.status)) { set.push("status = ?"); args.push(b.status); }
    if (b.grade && typeof b.grade === "object" && ["Grade", "Borderline", "Skip"].includes(b.grade.call)) {
      if (set.length) return json({ error: "Save the answer by itself." }, 400);
      set.push("grade = ?"); args.push(JSON.stringify({ call: b.grade.call, edge: Math.round(+b.grade.edge * 100) / 100 || 0, at: Date.now() }));
    }
    if (!set.length) return json({ error: "Nothing to change." }, 400);
    await DB.batch(ids.map((id) => DB.prepare(`UPDATE card_photos SET ${set.join(", ")} WHERE id = ?`).bind(...args, id)));
    return json({ ok: true });
  }
  return json({ error: "method" }, 405);
}
