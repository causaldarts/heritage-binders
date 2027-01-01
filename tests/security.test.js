// node --test tests/*.test.js  (sign-in, two-step, limits; CompSniper is faked)
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { d1 } from "./_d1.js";
import { onRequestPost as login } from "../functions/api/login.js";
import { onRequestGet as me } from "../functions/api/me.js";
import { onRequestGet as secGet, onRequestPost as secPost } from "../functions/api/security.js";
import { onRequestGet as guestsGet, onRequestPost as guestsPost } from "../functions/api/guests.js";
import { onRequestPost as agree } from "../functions/api/consign/friend.js";
import { onRequestGet as auctions } from "../functions/api/auctions.js";
import { addressOf, guestDb } from "../functions/_lib/auth.js";
import { cs, metered } from "../functions/_lib/compsniper.js";
import { cdb, nameFits, makeState, stateOk } from "../functions/_lib/consign.js";
import { codeAt, stepAt } from "../functions/_lib/totp.js";

// Wrong tries wait 0.8 s on purpose; not here.
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...a) => realTimeout(f, ms === 800 ? 0 : ms, ...a);

const PW = "correct horse battery";
const env = (x = {}) => ({ ADMIN_PASSWORD: PW, DB: d1(), COMPSNIPER_API_KEY: "k", EBAY_CLIENT_ID: "i", EBAY_CLIENT_SECRET: "s", ...x });
const req = (body, { ip = "1.1.1.1", token, cookie, url = "https://gavelandglove.com/api/x" } = {}) => new Request(url, {
  method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
  headers: { "cf-connecting-ip": ip, ...(token ? { authorization: "Bearer " + token } : {}), ...(cookie ? { cookie } : {}) } });
const run = async (fn, e, body, o) => { const r = await fn({ request: req(body, o), env: e, waitUntil() {} }); return { status: r.status, cookie: (r.headers.get("set-cookie") || "").split(";")[0], ...(await r.json()) }; };
const oldToken = (payload, prefix = "") => prefix + createHmac("sha256", "heritage:" + PW).update(payload).digest("base64url");

test("owner signs in; the token and an old one both work; a made-up one doesn't", async () => {
  const e = env(), a = await run(login, e, { password: PW });
  assert.equal(a.role, "owner");
  assert.equal((await run(me, e, null, { token: a.token })).role, "owner");
  const exp = String(Date.now() + 1e9);
  assert.equal((await run(me, e, null, { token: oldToken(exp, exp + ".") })).role, "owner");
  assert.equal((await run(me, e, null, { token: exp + ".nope" })).status, 401);
  const past = String(Date.now() - 1);
  assert.equal((await run(me, e, null, { token: oldToken(past, past + ".") })).status, 401);
});

test("changing the password ends every sign-in", async () => {
  const e = env(), a = await run(login, e, { password: PW });
  e.ADMIN_PASSWORD = "another";
  assert.equal((await run(me, e, null, { token: a.token })).status, 401);
});

test("tries are limited even when they all arrive at once", async () => {
  const e = env();
  const all = await Promise.all(Array.from({ length: 40 }, (_, i) => run(login, e, { password: "guess" + i })));
  assert.equal(all.filter((r) => r.status === 401).length, 10);
  assert.equal(all.filter((r) => r.status === 429).length, 30);
  assert.equal((await run(login, e, { password: PW })).status, 429);
  assert.equal((await run(login, e, { password: PW }, { ip: "2.2.2.2" })).role, "owner");
});

test("a guest's good code doesn't start the count of wrong tries over", async () => {
  const e = env();
  await (await guestDb(e)).prepare("INSERT INTO aw_guests VALUES ('guest01', 'Sam', 'ABCDEFGH', 1)").run();
  for (let i = 0; i < 9; i++) await run(login, e, { password: "no" + i, friends: true });
  assert.equal((await run(login, e, { password: "abcd-efgh", friends: true })).role, "guest");
  assert.equal((await run(login, e, { password: "no", friends: true })).status, 401);
  assert.equal((await run(login, e, { password: "no", friends: true })).status, 429);
});

test("guessing from many addresses: owner password only from a known device, friends unaffected", async () => {
  const e = env(), first = await run(login, e, { password: PW }, { ip: "9.9.9.9" });
  await (await guestDb(e)).prepare("INSERT INTO aw_guests VALUES ('guest01', 'Sam', 'ABCDEFGH', 1)").run();
  for (let i = 0; i < 100; i++) await run(login, e, { password: "g" + i }, { ip: "10.0.0." + i });
  assert.equal((await run(login, e, { password: PW }, { ip: "3.3.3.3" })).status, 429);
  assert.equal((await run(login, e, { password: PW }, { ip: "3.3.3.3", cookie: "gg_owner_device=9999999999999.fake" })).status, 429);
  assert.equal((await run(login, e, { password: PW }, { ip: "3.3.3.3", cookie: first.cookie })).role, "owner");
  assert.equal((await run(login, e, { password: "ABCDEFGH", friends: true }, { ip: "4.4.4.4" })).role, "guest");
});

test("IPv6 counts by network", () => {
  const a = (ip) => addressOf(req(null, { ip }));
  assert.equal(a("2001:db8:1:2:aaaa::1"), a("2001:0db8:1:2:ffff:1:2:3"));
  assert.notEqual(a("2001:db8:1:2::1"), a("2001:db8:1:3::1"));
  assert.equal(a("2001:db8::1"), a("2001:db8:0:0:9::"));
  assert.equal(a("5.6.7.8"), "5.6.7.8");
});

test("TOTP matches the RFC 6238 test values", async () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  for (const [t, code] of [[59, "287082"], [1111111109, "081804"], [20000000000, "353130"]]) assert.equal(await codeAt(secret, stepAt(t * 1000)), code);
});

test("two-step sign-in: set up, needed, each code once, off again", async () => {
  const e = env(), { token } = await run(login, e, { password: PW }), S = (b, o) => run(secPost, e, { password: PW, ...b }, { token, ...o });
  const { secret } = await S({ action: "otp-start" });
  assert.match((await S({ action: "otp-on", newCode: "000" })).error, /didn't match/);
  assert.equal((await run(login, e, { password: PW })).role, "owner");              // not on until confirmed
  assert.equal((await S({ action: "otp-on", newCode: await codeAt(secret, stepAt(Date.now()) - 1) })).twoStep, true);
  const asked = await run(login, e, { password: PW });
  assert.equal(asked.status, 401); assert.equal(asked.needCode, true); assert.equal(asked.token, undefined);
  assert.equal((await run(login, e, { password: "wrong" })).needCode, undefined);
  const code = await codeAt(secret, stepAt(Date.now()));
  assert.equal((await run(login, e, { password: PW, code })).role, "owner");
  assert.match((await run(login, e, { password: PW, code })).error, /already used/);
  assert.equal((await S({ action: "otp-off" })).needCode, true);
  assert.equal((await run(login, { ...e, OWNER_2FA: "off" }, { password: PW })).role, "owner");
  assert.equal((await S({ action: "otp-off", code: await codeAt(secret, stepAt(Date.now()) + 1) })).twoStep, false);
  assert.equal((await run(login, e, { password: PW })).role, "owner");
});

test("security actions need the password again; sign out everywhere ends old and new sign-ins", async () => {
  const e = env(), a = await run(login, e, { password: PW }), b = await run(login, e, { password: PW });
  const exp = String(Date.now() + 1e9), old = oldToken(exp, exp + ".");
  assert.equal((await run(secPost, e, { action: "signout", password: "x" }, { token: a.token })).status, 403);
  assert.equal((await run(secPost, e, { action: "signout", password: PW })).status, 401);
  const out = await run(secPost, e, { action: "signout", password: PW }, { token: a.token });
  for (const t of [a.token, b.token, old]) assert.equal((await run(me, e, null, { token: t })).status, 401);
  assert.equal((await run(me, e, null, { token: out.token })).role, "owner");
  assert.equal((await run(secGet, e, null, { token: out.token })).signIns.length, 2);
});

test("the owner has no lookup limit; requests are counted, failures aren't", async () => {
  const e = env({ COMPSNIPER_FRIEND_DAILY: "1", COMPSNIPER_GUEST_DAILY: "1" }); let status = 200;
  globalThis.fetch = async () => new Response("{}", { status });
  const one = () => metered(e, { role: "owner" }, (x) => cs(x, "/scrape", {}));
  await Promise.all(Array.from({ length: 300 }, one));
  status = 500; await assert.rejects(one, /500/);
  const { token } = await run(login, e, { password: PW }), s = await run(secGet, e, null, { token });
  assert.equal(s.lookups.today, 300);
  assert.deepEqual(s.lookups.people, [{ name: "You", n: 300, limit: null }]);
});

test("a friend's daily lookups hold when sent all at once", async () => {
  const e = env({ COMPSNIPER_FRIEND_DAILY: "3" }); let n = 0;
  globalThis.fetch = async () => { n++; return new Response("{}"); };
  await Promise.allSettled(Array.from({ length: 20 }, () => metered(e, { role: "friend", id: "nick01" }, (x) => cs(x, "/scrape", {}))));
  assert.equal(n, 3);
});

test("shared code: one code, two people, one pool; new code signs both out; no consignment page", async () => {
  const e = env({ COMPSNIPER_GUEST_DAILY: "2" }), { token } = await run(login, e, { password: PW });
  const g = (await run(guestsGet, e, null, { token })).guests[0];
  assert.equal(g.shared, true);
  const again = (await run(guestsGet, e, null, { token })).guests;
  assert.equal(again.length, 1); assert.equal(again[0].login, g.login);
  const a = await run(login, e, { password: g.login, friends: true }, { ip: "5.5.5.5" }), b = await run(login, e, { password: g.login, friends: true }, { ip: "6.6.6.6" });
  assert.equal(a.role, "guest");
  globalThis.fetch = async (u) => new Response(JSON.stringify(String(u).includes("oauth2") ? { access_token: "t" } : { title: "2024 Bowman Chrome Jane Doe Auto " + (String(u).match(/\/item\/(\d)/) || [])[1], items: [] }));
  const sold = (t, id) => run(auctions, e, null, { token: t, url: "https://x.com/api/auctions?sold=" + id });
  assert.equal((await sold(a.token, "123456789012")).usage.left, 1);
  assert.equal((await sold(b.token, "223456789012")).usage.left, 0);
  assert.match((await sold(a.token, "323456789012")).error, /Everyone with a guest code shares 2/);
  await (await guestDb(e)).prepare("INSERT INTO aw_guests VALUES ('guest01', 'Sam', 'ABCDEFGH', 1)").run();   // a one-person guest code: same pool
  const sam = await run(login, e, { password: "ABCDEFGH", friends: true }, { ip: "7.7.7.7" });
  assert.equal((await sold(sam.token, "423456789012")).status, 429);
  assert.equal((await run(agree, e, { action: "agree", name: "Sam" }, { token: a.token })).status, 401);
  await run(guestsPost, e, { action: "reset", id: "shared" }, { token });
  for (const t of [a.token, b.token]) assert.equal((await run(me, e, null, { token: t })).status, 401);
});

test("agreement: needs the friend's sign-in and their own name; the private link can't accept", async () => {
  const e = env();
  await (await cdb(e)).prepare("INSERT INTO cs_friends (id, name, code, link, login, rate) VALUES ('friend01', 'Jake Smith', 'JAKE', 'linklinklinklinklink12', 'JJJJKKKK', -1)").run();
  assert.equal((await run(agree, e, { action: "agree", name: "Jake Smith", l: "linklinklinklinklink12" })).status, 401);
  const { token } = await run(login, e, { password: "jjjj kkkk", friends: true });
  assert.equal((await run(agree, e, { action: "agree", name: "Mickey Mouse" }, { token })).status, 400);
  assert.equal((await run(agree, e, { action: "agree", name: "Jacob Smith" }, { token })).agreement.accepted.current, true);
  const exp = String(Date.now() + 1e9);
  assert.equal((await run(me, e, null, { token: oldToken("friend|friend01|" + exp + "|JJJJKKKK", "f.friend01." + exp + ".") })).role, "friend");
  assert.ok(nameFits("Nicholas Williamson", "Nick") && !nameFits("Mickey Mouse", "Jake"));
});

test("eBay connect state is ours only", async () => {
  const e = env(), s = await makeState(e);
  assert.equal(await stateOk(e, s), true);
  assert.equal(await stateOk(e, s + "x"), false);
});
