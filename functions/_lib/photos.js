// Uploaded photos: the CARD_PHOTOS R2 bucket when one is bound (10 GB free), else the PHOTOS KV namespace
// (1 GB on Cloudflare's free plan). Reads look in both, so a bucket can be added later without moving anything.
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function putPhoto(env, buf, type) {
  const id = newId();
  if (env.CARD_PHOTOS) await env.CARD_PHOTOS.put(id, buf, { httpMetadata: { contentType: type } });
  else await env.PHOTOS.put(id, buf, { metadata: { type } });
  return id;
}
export async function getPhoto(env, id) {
  const r = env.PHOTOS && (await env.PHOTOS.getWithMetadata(id, { type: "arrayBuffer" }));
  if (r?.value) return { body: r.value, type: r.metadata?.type || "image/jpeg" };
  const o = env.CARD_PHOTOS && (await env.CARD_PHOTOS.get(id));
  return o ? { body: o.body, type: o.httpMetadata?.contentType || "image/jpeg" } : null;
}
export async function deletePhoto(env, id) {
  await env.PHOTOS.delete(id);
  if (env.CARD_PHOTOS) await env.CARD_PHOTOS.delete(id);
}
