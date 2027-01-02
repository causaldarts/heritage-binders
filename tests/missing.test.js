// node --test tests/*.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { d1 } from "./_d1.js";
import { putDoc } from "../functions/_lib/auth.js";
import { onRequestGet as missing } from "../functions/api/missing.js";
import { parseSet } from "../functions/_lib/heritage.js";

const site = new URL("../site/", import.meta.url);
const ASSETS = { fetch: async (u) => new Response(await readFile(new URL("." + new URL(u).pathname, site))) };
const get = async (env) => (await missing({ env, request: new Request("https://x.test/api/missing") })).json();

test("missing: started binders only, newest first, without the owned cards", async () => {
  const env = { DB: d1(), ASSETS };
  await putDoc(env, "binder/collection", { owned: { 1: true, 2: true, 3: false } });
  await putDoc(env, "binder/collection-2014", { owned: { 5: true } });
  await putDoc(env, "binder/collection-2020", { owned: {} });
  await putDoc(env, "binder/collection-2021", { photos: {} });
  await putDoc(env, "binder/added", { list: [] });
  const { sets } = await get(env);
  assert.deepEqual(sets.map((s) => [s.y, s.total, s.miss.length]), [[2026, 400, 398], [2014, 600, 599]]);
  assert.equal(sets[0].miss[0][0], 3);
  assert.ok(!sets[1].miss.some((c) => c[0] === 5));
  assert.equal(typeof sets[1].teams[sets[1].miss[0][2]], "string");
});

test("missing: a finished binder and an empty site give nothing", async () => {
  const env = { DB: d1(), ASSETS };
  assert.deepEqual(await get(env), { sets: [] });
  const { cards } = parseSet(await readFile(new URL("sets/2026.js", site), "utf8"));
  await putDoc(env, "binder/collection", { owned: Object.fromEntries(cards.map((c) => [c[0], true])) });
  assert.deepEqual(await get(env), { sets: [] });
});

test("every checklist file can be read by the server", async () => {
  for (const f of await readdir(new URL("sets/", site))) {
    const d = parseSet(await readFile(new URL("sets/" + f, site), "utf8"));
    assert.equal(d.year, +f.slice(0, 4));
    assert.ok(d.cards.length >= 400 && d.teams.length);
  }
});
