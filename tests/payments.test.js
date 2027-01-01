// node --test tests/*.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./_d1.js";
import { cdb } from "../functions/_lib/consign.js";
import { onRequestPost } from "../functions/api/consign/index.js";
import { onRequestPost as login } from "../functions/api/login.js";

const PW = "a-long-owner-password-1";
async function setup() {
  const env = { DB: d1(), ADMIN_PASSWORD: PW };
  const DB = await cdb(env);
  await DB.prepare("INSERT INTO cs_friends (id, name, code, link, login, rate) VALUES ('f1', 'Jake', 'JAKE', 'l', 'JJJJKKKK', 20)").run();
  const at = (body, token) => ({ env, request: new Request("https://x.com/api", { method: "POST", headers: { "content-type": "application/json", origin: "https://x.com", ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body) }) });
  const { token } = await (await login(at({ password: PW }))).json();
  const post = async (b) => { const r = await onRequestPost(at(b, token)); return { status: r.status, ...(await r.json()) }; };
  const count = async (t) => (await DB.prepare("SELECT COUNT(*) AS n FROM " + t).first()).n;
  return { post, count };
}
const ready = setup();
const once = "0f8fad5b-d9cb-469f-a165-70867728950e";

test("a payment sent twice from the same form is recorded once", async () => {
  const { post, count } = await ready, pay = { action: "markPaid", friendId: "f1", amount: "10", once };
  assert.equal((await post(pay)).status, 200);
  assert.equal((await post(pay)).status, 200);
  assert.equal(await count("cs_payouts"), 1);
  const other = await post({ ...pay, amount: "12" });
  assert.equal(other.status, 400);
  assert.match(other.error, /\$10\.00 was already recorded/);
  await post({ ...pay, once: "1f8fad5b-d9cb-469f-a165-70867728950e" });   // a second real payment of the same amount still counts
  assert.equal(await count("cs_payouts"), 2);
  await Promise.all([1, 2].map(() => post({ ...pay, once: "2f8fad5b-d9cb-469f-a165-70867728950e" })));
  assert.equal(await count("cs_payouts"), 3);
});

test("a sale added twice from the same form is recorded once", async () => {
  const { post, count } = await ready, sale = { action: "addSale", friendId: "f1", title: "Card", received: "8", once };
  await post(sale); await post(sale);
  assert.equal(await count("cs_items"), 1);
});
