import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { onRequest as cards } from "../functions/api/cards/index.js";
import { onRequestGet as thumb } from "../functions/api/cards/thumb.js";
import { onRequestGet as blob } from "../functions/_blob/[id].js";
import { makeToken } from "../functions/_lib/auth.js";

const kv = () => { const m = new Map(); return { m, put: async (k, v, o) => void m.set(k, { value: v, ...o }), delete: async (k) => void m.delete(k), getWithMetadata: async (k) => m.get(k) || { value: null } }; };
const env = (extra) => ({ ADMIN_PASSWORD: "pw", DB: d1(), PHOTOS: kv(), ...extra });
const pic = (n, type = "image/jpeg") => new File([new Uint8Array(n).fill(7)], "x.jpg", { type });
async function call(e, method, path, body, token) {
  const headers = { authorization: "Bearer " + (token ?? (await makeToken(e))) };
  const r = await cards({ env: e, request: new Request("https://x/api/cards" + path, { method, headers, body }) });
  return { status: r.status, ...(await r.json()) };
}
const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const add = async (e, o = {}) => (await call(e, "POST", "", form({ front: pic(10), back: pic(20), thumb: btoa("tiny"), box: " Box  3 ", ...o }))).card;

test("only the owner gets in", async () => {
  const e = env();
  for (const m of ["GET", "DELETE"]) assert.equal((await call(e, m, "", undefined, "nope")).status, 401);
});

test("add, list, change, delete", async () => {
  const e = env(), c = await add(e);
  assert.equal(c.box, "Box 3"); assert.equal(c.status, "have"); assert.equal(c.bytes, 30);
  assert.equal(e.PHOTOS.m.size, 2);
  const p = await blob({ env: e, params: { id: c.back } });
  assert.equal((await p.arrayBuffer()).byteLength, 20);
  assert.equal(await (await thumb({ env: e, request: new Request("https://x/?id=" + c.id) })).text(), "tiny");
  assert.equal((await call(e, "PATCH", "", JSON.stringify({ ids: [c.id], title: "2024 Bowman", status: "listed" }))).ok, true);
  const got = await call(e, "GET", "");
  assert.equal(got.cards[0].title, "2024 Bowman"); assert.equal(got.cards[0].status, "listed"); assert.equal(got.cards[0].box, "Box 3");
  assert.equal(got.reader, false); assert.equal("thumb" in got.cards[0], false);
  await call(e, "DELETE", "", JSON.stringify({ ids: [c.id] }));
  assert.equal(e.PHOTOS.m.size, 0); assert.equal((await call(e, "GET", "")).cards.length, 0);
});

test("turns away what isn't a photo, and leaves nothing behind when storage fails", async () => {
  const e = env();
  assert.equal((await call(e, "POST", "", form({ front: pic(5, "text/html") }))).status, 413);
  assert.equal((await call(e, "POST", "", form({ front: pic(5 * 1024 * 1024) }))).status, 413);
  const put = e.PHOTOS.put; let n = 0;
  e.PHOTOS.put = async (...a) => { if (++n === 2) throw new Error("full"); return put(...a); };
  assert.equal((await call(e, "POST", "", form({ front: pic(1), back: pic(1), thumb: "" }))).status, 507);
  assert.equal(e.PHOTOS.m.size, 0);
});

test("a bucket is used when there is one, and older photos still open", async () => {
  const e = env(), old = await add(e), m = new Map();
  e.CARD_PHOTOS = { put: async (k, v, o) => void m.set(k, { body: v, ...o }), get: async (k) => m.get(k) || null, delete: async (k) => void m.delete(k) };
  const c = await add(e);
  assert.equal(m.size, 2); assert.equal(e.PHOTOS.m.size, 2);
  for (const id of [old.front, c.front]) assert.equal((await blob({ env: e, params: { id } })).status, 200);
});

test("naming: needs a key, fills only an empty name, and reports trouble", async (t) => {
  const e = env(), c = await add(e);
  assert.equal((await call(e, "POST", "?read=" + c.id, "QUJD")).status, 409);
  e.ANTHROPIC_API_KEY = "k";
  let sent, reply = { status: 200, body: { stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: '{"title":"2024 Bowman Paul Skenes"}' }] } };
  t.mock.method(globalThis, "fetch", async (u, o) => { sent = JSON.parse(o.body); return new Response(JSON.stringify(reply.body), { status: reply.status }); });
  assert.equal((await call(e, "POST", "?read=" + c.id, 'QUJD","x":"')).status, 415);
  assert.equal((await call(e, "POST", "?read=" + c.id, "QUJD")).card.title, "2024 Bowman Paul Skenes");
  assert.equal(sent.messages[0].content[0].source.data, "QUJD");
  await call(e, "PATCH", "", JSON.stringify({ ids: [c.id], title: "Mine" }));
  assert.equal((await call(e, "POST", "?read=" + c.id, "QUJD")).card.title, "Mine");
  reply = { status: 401, body: {} };
  assert.equal((await call(e, "POST", "?read=" + c.id, "QUJD")).status, 502);
});
