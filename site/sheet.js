// Reads a spreadsheet in the browser: every sheet of an .xlsx, or a .csv, as rows of cells. Used by /ranker and /collection.
async function unzip(buf) {
  const d = new DataView(buf), out = {}, bytes = new Uint8Array(buf); let e = buf.byteLength - 22;
  while (e >= 0 && d.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("That isn't an Excel file.");
  let at = d.getUint32(e + 16, true);
  for (let n = d.getUint16(e + 10, true); n > 0; n--) {
    const how = d.getUint16(at + 10, true), size = d.getUint32(at + 20, true), nl = d.getUint16(at + 28, true), off = d.getUint32(at + 42, true), name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nl));
    const from = off + 30 + d.getUint16(off + 26, true) + d.getUint16(off + 28, true), raw = bytes.subarray(from, from + size);
    out[name] = async () => how === 0 ? new TextDecoder().decode(raw) : new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
    at += 46 + nl + d.getUint16(at + 30, true) + d.getUint16(at + 32, true);
  }
  return out;
}
// -> [[row, ...], ...], one list of rows per sheet, in the file's order.
export async function xlsxSheets(buf) {
  const z = await unzip(buf), xml = async (n) => new DOMParser().parseFromString(await z[n](), "application/xml"), text = (x) => [...x.getElementsByTagName("t")].map((t) => t.textContent).join("");
  const S = z["xl/sharedStrings.xml"] ? [...(await xml("xl/sharedStrings.xml")).getElementsByTagName("si")].map(text) : [];
  const names = Object.keys(z).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)[0]) - parseInt(b.match(/\d+/)[0]));
  const out = [];
  for (const n of names) out.push([...(await xml(n)).getElementsByTagName("row")].map((r) => {
    const o = [];
    for (const c of r.getElementsByTagName("c")) {
      let i = 0; for (const ch of (c.getAttribute("r") || "").replace(/\d/g, "")) i = i * 26 + ch.charCodeAt(0) - 64;
      const v = c.getElementsByTagName("v")[0]?.textContent, t = c.getAttribute("t");
      o[i - 1] = t === "s" ? S[+v] : t === "inlineStr" ? text(c) : t === "e" ? "" : v;
    }
    return Array.from(o);
  }));
  return out;
}
export function csvRows(t) {
  t = t.replace(/^\uFEFF/, ""); const rows = []; let row = [], v = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { v += '"'; i++; } else q = false; } else v += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(v); v = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(v); rows.push(row); row = []; v = ""; } else v += c;
  }
  if (v || row.length) { row.push(v); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
