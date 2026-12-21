// Six-digit codes from an authenticator app (TOTP, RFC 6238: SHA-1, 30 seconds, 6 digits).
const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const newSecret = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => ABC[b & 31]).join("");
function bytesOf(secret) {
  let bits = 0, n = 0; const out = [];
  for (const c of secret) { bits = (bits << 5) | ABC.indexOf(c); n += 5; if (n >= 8) { n -= 8; out.push((bits >> n) & 255); bits &= (1 << n) - 1; } }
  return new Uint8Array(out);
}
export const stepAt = (ms) => Math.floor(ms / 30e3);
export async function codeAt(secret, step) {
  const key = await crypto.subtle.importKey("raw", bytesOf(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const msg = new DataView(new ArrayBuffer(8)); msg.setUint32(0, Math.floor(step / 2 ** 32)); msg.setUint32(4, step >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg.buffer)), o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, "0");
}
// The 30-second step a code belongs to, or null when it's wrong. One step either side allows for clock drift.
export async function matchStep(secret, code, now = Date.now()) {
  const c = String(code || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  for (const d of [0, -1, 1]) if (await codeAt(secret, stepAt(now) + d) === c) return stepAt(now) + d;
  return null;
}
