// A browser can hold an old copy of a script for hours after an update, and a new page with an old script breaks. So every
// import carries a fingerprint of the file (?v=...), which changes when the file does.
// The menu bar and sign-in scripts are left out: they stand alone, so an old copy still works. After editing a shared script run:
//   STAMP=1 node --test tests/versions.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";

const dir = new URL("../site/", import.meta.url), file = (f) => readFileSync(new URL(f, dir), "utf8");
const IMPORT = /((?:from\s*|<script src=)["'](?:\.\/|\/)(?!gg-bar|login))([\w-]+\.js)(?:\?v=\w*)?(["'])/g;
const ready = new Map();
// A file with its own imports stamped first, so a change deep down changes everything above it.
const stamped = (f) => {
  if (!ready.has(f)) ready.set(f, file(f).replace(IMPORT, (_, a, g, z) => a + g + "?v=" + createHash("sha256").update(stamped(g)).digest("hex").slice(0, 8) + z));
  return ready.get(f);
};
// Pages the server writes (functions/) load scripts with a <script src> too.
const SRC = /(<script src=["']\/(?!gg-bar|login))([\w-]+\.js)(?:\?v=\w*)?(["'])/g, server = new URL("../functions/", import.meta.url);
test("scripts in server-written pages carry their current fingerprint too", () => {
  for (const f of readdirSync(server, { recursive: true }).filter((f) => f.endsWith(".js"))) {
    const u = new URL(f, server), was = readFileSync(u, "utf8"), now = was.replace(SRC, (_, a, g, z) => a + g + "?v=" + createHash("sha256").update(stamped(g)).digest("hex").slice(0, 8) + z);
    if (process.env.STAMP && now !== was) writeFileSync(u, now);
    assert.ok(process.env.STAMP || now === was, `functions/${f} loads an old script. Run: STAMP=1 node --test tests/versions.test.js`);
  }
});
test("every shared script is imported under its current fingerprint", () => {
  for (const f of readdirSync(dir).filter((f) => /\.(html|js)$/.test(f))) {
    if (process.env.STAMP && stamped(f) !== file(f)) writeFileSync(new URL(f, dir), stamped(f));
    assert.ok(stamped(f) === file(f), `${f} imports an old version. Run: STAMP=1 node --test tests/versions.test.js`);
  }
});
