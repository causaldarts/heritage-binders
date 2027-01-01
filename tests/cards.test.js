import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { onRequest as cards } from "../functions/api/cards/index.js";
import { onRequestGet as thumb } from "../functions/api/cards/thumb.js";
import { onRequestGet as blob } from "../functions/_blob/[id].js";
import { bestName, nameFrom } from "../functions/_lib/cardmatch.js";
import "../site/grade-math.js";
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

test("names from listings: no sales talk, other copies' serials or stray grades", () => {
  assert.equal(nameFrom("🔥 2024 Bowman Chrome Paul Skenes Gold Refractor 12/50 PSA 10 GEM MINT Read!"), "2024 Bowman Chrome Paul Skenes Gold Refractor /50");
  assert.equal(nameFrom("2023/24 Prizm Victor Wembanyama #136"), "2023/24 Prizm Victor Wembanyama #136");
  assert.equal(bestName(["Skenes Pirates card INVEST", "2024 Bowman Chrome Paul Skenes #1 RC", "2024 Bowman Chrome Paul Skenes #1 Rookie Pirates PSA 9", "2024 Topps Paul Skenes #1", "2024 Bowman Chrome Paul Skenes RC #1"]), "2024 Bowman Chrome Paul Skenes #1 RC");
  assert.equal(bestName([]), "");
});

test("identifying: a suggestion to check, which never replaces a name the owner agreed with", async (t) => {
  const e = env({ EBAY_CLIENT_ID: "i", EBAY_CLIENT_SECRET: "s" }), c = await add(e);
  let titles = ["2024 Bowman Paul Skenes #1", "2024 Bowman Paul Skenes #1", "Lot of 5 Skenes", "2024 Bowman Chrome Paul Skenes #1"], sent, down = false;
  t.mock.method(globalThis, "fetch", async (u, o) => {
    if (String(u).includes("oauth")) return Response.json({ access_token: "t", expires_in: 7200 });
    if (String(u).includes("anthropic")) { sent = JSON.parse(o.body); return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: '{"title":"From Claude"}' }] }); }
    sent = { u: String(u), ...JSON.parse(o.body) };
    return down ? Response.json({ errors: [{ message: "No access" }] }, { status: 403 }) : Response.json({ itemSummaries: titles.map((title) => ({ title, image: { imageUrl: "https://i.ebayimg.com/images/g/x/s-l500.jpg" } })) });
  });
  const ask = async (q) => (await call(e, "POST", q, "QUJD"));
  let r = (await ask("?match=" + c.id)).card;
  assert.ok(sent.u.includes("search_by_image") && sent.image === "QUJD");
  assert.equal(r.title, "2024 Bowman Paul Skenes #1"); assert.equal(r.checked, 0);
  assert.deepEqual(r.matches.map((m) => m.title), ["2024 Bowman Paul Skenes #1", "2024 Bowman Chrome Paul Skenes #1"]);
  e.ANTHROPIC_API_KEY = "k";
  assert.equal((await ask("?read=" + c.id)).card.title, "From Claude");
  assert.ok(sent.messages[0].content[1].text.includes("- 2024 Bowman Chrome Paul Skenes #1"));
  await call(e, "PATCH", "", JSON.stringify({ ids: [c.id], checked: true }));
  r = (await ask("?match=" + c.id)).card;
  assert.equal(r.title, "From Claude"); assert.equal(r.checked, 1); assert.deepEqual(r.matches, []);
  assert.equal((await ask("?match=" + c.id + "&again=1")).card.checked, 0);
  down = true;
  assert.match((await ask("?match=" + c.id)).error, /403.*No access/);
});

test("the grade answer is kept with the card until its name changes", async () => {
  const e = env(), c = await add(e, { title: "A" }), patch = (b) => call(e, "PATCH", "", JSON.stringify({ ids: [c.id], ...b }));
  assert.equal((await patch({ grade: { call: "<b>", edge: 1 } })).status, 400);
  await patch({ grade: { call: "Grade", edge: 12.345 } });
  let g = (await call(e, "GET", "")).cards[0];
  assert.equal(g.grade.call, "Grade"); assert.equal(g.grade.edge, 12.35);
  await patch({ title: "B" });
  assert.equal((await call(e, "GET", "")).cards[0].grade, null);
});

test("grade calls: same maths as /grade, and none without the prices", () => {
  const card = { set: "2024 Topps Chrome", name: "Paul Skenes #1" }, base = { source: "compsniper", card, prices: { raw: 20, psa10: 200, psa9: 40, psa8: 20 }, counts: { raw: 9, psa10: 9 }, pop: { total: 500, gemRate: 60, nineRate: 30 } };
  const V = (o, t = "2024 Topps Chrome Paul Skenes #1") => ggGrade.verdict({ ...base, ...o }, t);
  const v = V({});
  // 60% at 200, 30% at 40, 10% at 20, less 13.25% fees, $35.99 to grade, and what it nets raw
  assert.ok(Math.abs(v.m.edge - ((120 + 12 + 2 - 20) * 0.8675 - 35.99)) < 1e-9);
  assert.equal(v.call, "Grade"); assert.equal(v.warn, ""); assert.deepEqual(v.notes, []);
  assert.equal(V({ prices: { ...base.prices, psa10: 60 } }).call, "Skip");
  assert.equal(V({ prices: { raw: 20, psa10: null, psa9: 40 } }).call, null);
  assert.equal(V({ pop: { total: 3, gemRate: 100, nineRate: 0 } }).o.gem, ggGrade.USUAL.gem);
  assert.match(V({}, "2024 Topps Chrome Paul Skenes Gold Refractor /50 #1").warn, /gold/);
  assert.equal(V({}, "2024 Topps Chrome Roman Anthony Red Sox #1").warn, "");
});
