// Cards that start as photos: saving them and naming them. They are ordinary cards on /collection (table owned), so the rest,
// from moving to deleting, is in api/owned.
import { isOwner, json, setupProblem } from "../../_lib/auth.js";
import { ownedDb, oneCard, saveThumb, isThumb } from "../../_lib/owned.js";
import { PHOTO_TYPES, newId, putPhoto, deletePhoto } from "../../_lib/photos.js";
import { canRead, readCard } from "../../_lib/cardread.js";
import { matchCard } from "../../_lib/cardmatch.js";
import { ebayProblem } from "../../_lib/ebay.js";

const MAX_PHOTO = 4 * 1024 * 1024, MAX_READ = 3 * 1024 * 1024;
const clean = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const photo = (f) => f && typeof f === "object" && PHOTO_TYPES.includes(f.type) && f.size > 0 && f.size <= MAX_PHOTO;

export async function onRequest({ request, env }) {
  const problem = setupProblem(env);
  if (problem) return json({ error: problem }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  // An open copy of the old Cards page still asks for these.
  if (request.method !== "POST") return json({ error: "Your cards moved to the Collection page. Reload to go there." }, 410);
  const DB = await ownedDb(env), params = new URL(request.url).searchParams, match = params.get("match"), id = match ?? params.get("read");

  // POST ?match=<card id>, body: the front as base64 JPEG. Looks it up on eBay by photo and suggests a name.
  // POST ?read=<card id>, body: front and back side by side. Claude reads it, with those listings as a hint.
  // Neither changes a name the owner typed or agreed with, unless it's asked to look again (&again=1).
  if (id !== null) {
    if (match !== null ? ebayProblem(env) : !canRead(env)) return json({ error: "That way of identifying cards isn't set up." }, 409);
    const c = await oneCard(DB, id);
    if (!c) return json({ error: "That card isn't here any more." }, 404);
    const b64 = await request.text();
    if (b64.length > MAX_READ || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return json({ error: "photos only" }, 415);
    const free = params.get("again") === "1" ? "" : " AND (title = '' OR checked = 0)";
    try {
      if (match !== null) {
        const m = await matchCard(env, b64);
        await DB.prepare(`UPDATE owned SET title = COALESCE(NULLIF(?, ''), title), matches = ?, checked = 0, prices = NULL, grade = NULL WHERE id = ?${free}`).bind(m.title, JSON.stringify(m.matches), id).run();
      } else {
        const title = await readCard(env, b64, c.matches.map((m) => m.title));
        if (title) await DB.prepare(`UPDATE owned SET title = ?, checked = 0, prices = NULL, grade = NULL WHERE id = ?${free}`).bind(title, id).run();
      }
    } catch (e) { return json({ error: e.message }, 424); }       // Cloudflare swaps a 502's words for its own page
    return json({ card: await oneCard(DB, id) });
  }

  // POST multipart: front, back (optional), thumb, title, box.
  let f;
  try { f = await request.formData(); } catch { return json({ error: "photos only" }, 415); }
  const front = f.get("front"), back = f.get("back"), thumb = String(f.get("thumb") || ""), title = clean(f.get("title"), 200);
  if (!photo(front) || (back && !photo(back))) return json({ error: "Each photo has to be a picture under 4 MB." }, 413);
  if (thumb && !isThumb(thumb)) return json({ error: "photos only" }, 415);
  const saved = [];
  try {
    for (const p of [front, back]) if (p) saved.push(await putPhoto(env, await p.arrayBuffer(), p.type));
    const card = newId(), now = Date.now();
    await DB.prepare("INSERT INTO owned (id, title, player, photos, via, stage, box, added, updated) VALUES (?, ?, '', ?, 'photo', 'list', ?, ?, ?)")
      .bind(card, title, JSON.stringify(saved.map((p) => "/_blob/" + p)), clean(f.get("box"), 60), now, now).run();
    await saveThumb(env, saved[0], thumb);
    return json({ card: await oneCard(DB, card) });
  } catch (e) {
    await Promise.allSettled(saved.map((p) => deletePhoto(env, p)));       // no photos left behind without a card
    return json({ error: "Cloudflare didn't store that photo. If this keeps happening, today's free uploads or the free space may be used up." }, 507);
  }
}
