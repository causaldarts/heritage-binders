// Photos the owner uploads of their own cards, kept by functions/_lib/photos.js. Served at /_blob/<id>.
import { isOwner, json, setupProblem } from "../_lib/auth.js";
import { PHOTO_TYPES, putPhoto, deletePhoto } from "../_lib/photos.js";

const MAX = 4 * 1024 * 1024;

export async function onRequest({ request, env }) {
  const problem = setupProblem(env);
  if (problem) return json({ error: problem }, 500);
  if (!(await isOwner(request, env))) return json({ error: "sign in first" }, 401);
  const url = new URL(request.url);

  if (request.method === "POST") {
    const type = (request.headers.get("content-type") || "").split(";")[0];
    if (!PHOTO_TYPES.includes(type)) return json({ error: "photos only" }, 415);
    const buf = await request.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > MAX) return json({ error: "photo too large" }, 413);
    return json({ id: await putPhoto(env, buf, type) });
  }
  if (request.method === "DELETE") {
    const id = url.searchParams.get("id") || "";
    if (/^[\w-]{1,80}$/.test(id)) await deletePhoto(env, id);
    return json({ ok: true });
  }
  return json({ error: "method" }, 405);
}
