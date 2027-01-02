import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { onRequest as cards } from "../functions/api/cards/index.js";
import { onRequest as gradeSaved } from "../functions/api/grade-saved.js";
import { onRequest as owned } from "../functions/api/owned.js";
import { planPhotos, stageOf, named } from "../site/collection-math.js";
import { onRequestGet as thumb } from "../functions/api/cards/thumb.js";
import { onRequestGet as blob } from "../functions/_blob/[id].js";
import { bestName, nameFrom } from "../functions/_lib/cardmatch.js";
import "../site/grade-math.js";
import { makeToken } from "../functions/_lib/auth.js";

const kv = () => { const m = new Map(); return { m, put: async (k, v, o) => void m.set(k, { value: v, ...o }), delete: async (k) => void m.delete(k), getWithMetadata: async (k) => m.get(k) || { value: null } }; };
// One database, emptied for each test; a fresh wrapper around it is a server that has just started.
const raw = d1(), again = () => ({ ...raw });
const env = (extra) => { for (const { name } of raw.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) raw.raw.exec("DELETE FROM " + name); return { ADMIN_PASSWORD: "pw", DB: again(), PHOTOS: kv(), ...extra }; };
const pic = (n, type = "image/jpeg") => new File([new Uint8Array(n).fill(7)], "x.jpg", { type });
async function call(e, method, path, body, token) {
  const headers = { authorization: "Bearer " + (token ?? (await makeToken(e))) };
  const r = await cards({ env: e, request: new Request("https://x/api/cards" + path, { method, headers, body }) });
  return { status: r.status, ...(await r.json()) };
}
const act = async (e, body) => { const r = await owned({ env: e, request: new Request("https://x/api/owned", { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + (await makeToken(e)) }, body: body && JSON.stringify(body) }) }); return { status: r.status, ...(await r.json()) }; };
const idOf = (u) => u.slice(7);
const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const add = async (e, o = {}) => (await call(e, "POST", "", form({ front: pic(10), back: pic(20), thumb: btoa("tiny"), box: " Box  3 ", ...o }))).card;

test("only the owner gets in", async () => {
  const e = env();
  for (const m of ["GET", "DELETE", "POST"]) assert.equal((await call(e, m, "", undefined, "nope")).status, 401);
  assert.equal((await call(e, "GET", "")).status, 410);
});

test("a photographed card is an ordinary card: add, name, move, delete", async () => {
  const e = env(), c = await add(e);
  assert.equal(c.box, "Box 3"); assert.equal(c.stage, "list"); assert.equal(c.via, "photo"); assert.equal(c.photos.length, 2);
  assert.equal(e.PHOTOS.m.size, 2);
  const p = await blob({ env: e, params: { id: idOf(c.photos[1]) } });
  assert.equal((await p.arrayBuffer()).byteLength, 20);
  const small = (u) => thumb({ env: e, request: new Request("https://x/?id=" + idOf(u)) });
  assert.equal(await (await small(c.photos[0])).text(), "tiny"); assert.equal((await small(c.photos[1])).status, 302);
  await act(e, { action: "name", id: c.id, title: "2024 Bowman" });
  const got = await act(e, { action: "stage", ids: [c.id], stage: "listed" });
  assert.deepEqual([got.cards[0].title, got.cards[0].stage, got.cards[0].box, got.cards[0].checked], ["2024 Bowman", "listed", "Box 3", 1]);
  assert.equal(got.reader, false);
  assert.equal((await act(e, { action: "stage", ids: [c.id], stage: "sold" })).status, 400);
  await act(e, { action: "tab", ids: [c.id], tab: "main" });
  assert.equal(e.DB.raw.prepare("SELECT tab FROM owned WHERE id = ?").get(c.id).tab, "main");
  assert.equal((await act(e, { action: "tab", ids: [c.id], tab: "x" })).status, 400);
  await act(e, { action: "remove", id: c.id });
  assert.equal(e.PHOTOS.m.size, 0); assert.equal((await act(e)).cards.length, 0);
  assert.equal(e.DB.raw.prepare("SELECT COUNT(*) AS n FROM owned_thumbs").get().n, 0);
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
  for (const id of [old.photos[0], c.photos[0]].map(idOf)) assert.equal((await blob({ env: e, params: { id } })).status, 200);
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
  await act(e, { action: "name", id: c.id, title: "Mine" });
  assert.equal((await call(e, "POST", "?read=" + c.id, "QUJD")).card.title, "Mine");
  reply = { status: 401, body: {} };
  assert.equal((await call(e, "POST", "?read=" + c.id, "QUJD")).status, 424);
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
  await act(e, { action: "name", id: c.id });
  r = (await ask("?match=" + c.id)).card;
  assert.equal(r.title, "From Claude"); assert.equal(r.checked, 1); assert.deepEqual(r.matches, []);
  assert.equal((await ask("?match=" + c.id + "&again=1")).card.checked, 0);
  down = true;
  assert.match((await ask("?match=" + c.id)).error, /403.*No access/);
});

test("the grade answer is kept with the card until its name changes", async () => {
  const e = env(), c = await add(e, { title: "A" }), g = (b) => act(e, { action: "graded", id: c.id, ...b });
  assert.equal((await g({ call: "<b>", edge: 1 })).status, 400); assert.equal((await g({ call: "Skip" })).status, 400);
  const k = (await g({ call: "Grade", edge: 12.345, o: { raw: "20", junk: 1 } })).cards[0].grade;
  assert.equal(k.call, "Grade"); assert.equal(k.edge, 12.35); assert.equal(k.o.raw, "20"); assert.equal("junk" in k.o, false);
  assert.equal((await act(e, { action: "name", id: c.id, title: "B" })).cards[0].grade, null);
});

test("the old photo library's cards come over once, whole, and its records stay", async () => {
  const [f1, b1, f2, f3] = ["1", "2", "3", "4"].map((x) => x.repeat(32)), e = env(), q = (s, ...v) => e.DB.raw.prepare(s).run(...v);
  // the table as first made, before names and grades were added to it
  q("CREATE TABLE card_photos (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', box TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'have', front TEXT NOT NULL, back TEXT, thumb TEXT NOT NULL DEFAULT '', bytes INTEGER NOT NULL, added INTEGER NOT NULL)");
  q(`INSERT INTO card_photos VALUES ('a','2024 Topps','Box 1','have','${f1}','${b1}','QUJD',5,100)`);
  q(`INSERT INTO card_photos VALUES ('b','','','listed','${f2}',NULL,'',5,200)`);
  let L = (await act(e)).cards;
  assert.deepEqual(L.map((c) => [c.id, c.title, c.box, c.stage, c.photos, c.added]), [["b", "", "", "listed", ["/_blob/" + f2], 200], ["a", "2024 Topps", "Box 1", "list", ["/_blob/" + f1, "/_blob/" + b1], 100]]);
  assert.equal(await (await thumb({ env: e, request: new Request("https://x/?id=" + f1) })).text(), "ABC");
  await act(e, { action: "remove", id: "a" });
  // a new start of the server: a deleted card doesn't come back, and one saved by an old page meanwhile does come over
  q(`INSERT INTO card_photos (id,title,box,status,front,back,thumb,bytes,added) VALUES ('c','Late','','have','${f3}',NULL,'',5,300)`);
  const e2 = { ...e, DB: again() };
  L = (await act(e2)).cards;
  assert.deepEqual(L.map((c) => c.id), ["c", "b"]);
  assert.equal(e.DB.raw.prepare("SELECT COUNT(*) AS n FROM card_photos").get().n, 3);
});

test("a photographed card that's already on the list: its photos move to it", async () => {
  const e = env(), t = "2024 Bowman Chrome Paul Skenes #1";
  await act(e, { action: "add", title: t, paid: "20", stage: "keep" });
  const c = await add(e, { title: t }), d = await add(e, { title: "2023 Topps Chrome Elly De La Cruz #5" });
  let L = (await act(e)).cards, plan = planPhotos(L);
  const to = L.find((x) => x.paid === 2000).id;
  assert.deepEqual(plan, [{ id: c.id, ids: [to], sure: true }]);
  L = (await act(e, { action: "join", pairs: [{ id: c.id, to }, { id: d.id, to: d.id }, { id: to, to: d.id }] })).cards;
  assert.equal(L.length, 2);
  const k = L.find((x) => x.id === to);
  assert.deepEqual([k.paid, k.photos, k.box, k.stage], [2000, c.photos, "Box 3", "list"]);
  assert.equal(e.PHOTOS.m.size, 4);
  const again = await add(e, { title: t });
  assert.equal(planPhotos((await act(e)).cards).length, 1);
  assert.equal(planPhotos((await act(e, { action: "alone", ids: [again.id] })).cards).length, 0);
});

test("where a card is: sold, then on eBay, then what was picked", () => {
  assert.equal(stageOf({ soldAt: 1, stage: "list" }, true), "sold"); assert.equal(stageOf({ stage: "keep" }, true), "listed");
  assert.equal(stageOf({ stage: "list" }), "list"); assert.equal(stageOf({}), "keep"); assert.equal(stageOf({ via: "listing" }), "list");
  assert.equal(named({ title: "A", checked: 0 }), false); assert.equal(named({ title: "A", checked: null }), true); assert.equal(named({ title: "" }), false);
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

test("calculator entries without a card: only the owner's, the same everywhere, replaced by name", async () => {
  const e = env(), go = async (body, token) => { const r = await gradeSaved({ env: e, request: new Request("https://x/api/grade-saved", { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + (token ?? (await makeToken(e))) }, body: body && JSON.stringify(body) }) }); return { status: r.status, ...(await r.json()) }; };
  assert.equal((await go(null, "nope")).status, 401);
  await go({ put: [{ card: "A", raw: 5, junk: 1 }, { card: "B", raw: 6 }, { raw: 1 }] });
  assert.deepEqual((await go({ put: [{ card: "B", raw: 9 }] })).saved.map((o) => [o.card, o.raw]), [["B", "9"], ["A", "5"]]);
  assert.deepEqual((await go({ del: "B" })).saved.map((o) => o.card), ["A"]);
  assert.equal("junk" in (await go()).saved[0], false);
});
