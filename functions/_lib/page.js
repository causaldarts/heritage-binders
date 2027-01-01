// The frame for pages the server writes (/heritage/<year>, /checklists, /shop/<player>): head, header, footer, look.
// Written on the server so search engines and link previews read the same page people do.
export const ORIGIN = "https://gavelandglove.com";
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const money = (v) => "$" + Number(v || 0).toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ",");

const CSS = `:root{--paper:#f3ebda;--stock:#ecdfc1;--surface:#fffdf7;--line:#d3c39f;--line-2:#b9a77f;--navy:#1f3a5f;--red:#b23a2e;--mustard:#d4a53a;--green:#2f5d46;--ink:#1f2a44;--muted:#6a604e;
--grain:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.8' numOctaves='3' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 .42 0 0 0 0 .32 0 0 0 0 .18 0 0 0 .07 0'/></filter><rect width='100%25' height='100%25' filter='url(%23n)'/></svg>");
--body:"Barlow","Helvetica Neue",Arial,sans-serif;--cond:"Barlow Condensed","Arial Narrow",Arial,sans-serif;color-scheme:light}
*{box-sizing:border-box}[hidden]{display:none!important}
html{background:var(--paper)}
body{margin:0;min-height:100vh;background:var(--grain),var(--paper);color:var(--ink);font-family:var(--body);line-height:1.4}
a{color:var(--navy)}
:focus-visible{outline:3px solid var(--mustard);outline-offset:2px}
body>header{display:flex;align-items:center;gap:8px;padding:10px 18px;border-bottom:3px solid var(--navy);box-shadow:0 2px 0 var(--paper),0 4px 0 var(--red);background:var(--paper)}
.home{display:flex;align-items:center;gap:10px;text-decoration:none;margin-right:auto}
.home b{font:700 1.5rem/1 var(--cond);text-transform:uppercase;letter-spacing:.03em;color:var(--navy)}
.home b i{font-style:normal;color:var(--mustard)}
.btn{font:600 .92rem/1.2 var(--cond);letter-spacing:.06em;text-transform:uppercase;background:var(--navy);color:#fff8ec;border:1.5px solid var(--navy);border-radius:2px;padding:8px 13px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center}
.btn.ghost{background:transparent;color:var(--navy)}
.btn.red{background:var(--red);border-color:var(--red)}
main{max-width:1080px;margin:0 auto;padding:22px 16px 40px}
h1{margin:0;font:700 clamp(2.3rem,7vw,3.7rem)/.95 var(--cond);text-transform:uppercase;letter-spacing:.01em;color:var(--navy);text-wrap:balance}
.kick{margin:0 0 6px;font:600 1.05rem var(--cond);letter-spacing:.05em;text-transform:uppercase;color:var(--red)}
.kick a{color:inherit}
.lead{max-width:660px;margin:12px 0 14px;font-size:1.04rem}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 20px}
h2{margin:30px 0 12px;font:700 1.2rem/1 var(--cond);text-transform:uppercase;letter-spacing:.08em;border-bottom:3px solid var(--navy)}
h2 span{display:inline-block;background:var(--navy);color:var(--paper);padding:6px 12px 4px}
.note{color:var(--muted);font-size:.93rem;max-width:660px}
input[type=text],input[type=search]{font:16px var(--body);color:var(--ink);background:#fffdf6;border:1px solid var(--line-2);border-radius:0;padding:8px 10px;min-width:0}
.chip{font:600 .88rem var(--cond);letter-spacing:.06em;text-transform:uppercase;background:#fffdf6;color:var(--navy);border:1px solid var(--line-2);border-radius:0;padding:6px 11px;cursor:pointer}
.chip[aria-pressed=true]{background:var(--navy);color:#fff8ec;border-color:var(--navy)}
/* cards for sale: a white sleeve and a price sticker, as on the homepage */
.sale{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:18px 12px}
.sale a{display:block;text-decoration:none;color:inherit}
.sale .ph{display:block;position:relative;aspect-ratio:5/7;background:var(--surface);border:1px solid var(--line-2);padding:5px}
.sale a:hover .ph{border-color:var(--navy)}
.sale img{width:100%;height:100%;object-fit:contain;display:block;background:var(--stock)}
.sale .p{position:absolute;left:4px;bottom:-11px;background:#fff;border:1px solid var(--red);color:var(--red);padding:2px 7px 1px;font:700 1.1rem var(--cond);transform:rotate(-3deg)}
.sale .n{display:block;margin-top:16px;font-size:.85rem;line-height:1.3}
.sale .n small{display:block;font-size:.8rem;color:var(--muted)}
body>footer{max-width:1080px;margin:0 auto;padding:12px 16px 34px;display:flex;flex-wrap:wrap;gap:6px 16px;border-top:3px solid var(--navy);font:600 .95rem var(--cond);letter-spacing:.06em;text-transform:uppercase}
body>footer a{text-decoration:none}
body>header .btn{white-space:nowrap}
@media (max-width:560px){body>header{padding:10px 12px}body>header .btn{padding:8px 9px;font-size:.85rem}.home{gap:7px}.home b{font-size:1.08rem;white-space:nowrap}.sale{grid-template-columns:repeat(2,1fr)}}
`;

export const saleTile = (it, name, small) => `<li><a href="${esc(it.url)}" rel="noopener" target="_blank"><span class="ph">${it.image ? `<img src="/api/img?u=${encodeURIComponent(it.image)}" alt="" loading="lazy">` : ""}<span class="p">${money(it.price)}</span></span><span class="n">${esc(name)}${small ? `<small>${esc(small)}</small>` : ""}</span></a></li>`;

// o: { title, desc, path, css, body, scripts, attrs, index (false = keep out of search), status, maxAge }
export function page(o) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#f3ebda">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.desc)}">
${o.index === false ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${ORIGIN}${esc(o.path)}">`}
<link rel="icon" href="/brand/favicon.svg" type="image/svg+xml"><link rel="icon" href="/brand/favicon-32.png" sizes="32x32" type="image/png"><link rel="apple-touch-icon" href="/brand/apple-touch-icon.png">
<meta property="og:site_name" content="Gavel &amp; Glove"><meta property="og:title" content="${esc(o.title)}"><meta property="og:description" content="${esc(o.desc)}">
<meta property="og:url" content="${ORIGIN}${esc(o.path)}"><meta property="og:image" content="${esc(o.image || ORIGIN + "/brand/og-image.png")}"><meta name="twitter:card" content="summary_large_image">
<link rel="preload" href="/fonts/barlow-latin-400.woff2" as="font" type="font/woff2" crossorigin><link rel="preload" href="/fonts/barlow-condensed-latin-700.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/fonts/fonts.css">
<style>${CSS}${o.css || ""}</style>
<script src="/gg-bar.js" defer></script>
</head><body${o.attrs || ""}>
<header><a class="home" href="/" aria-label="Gavel &amp; Glove home"><img src="/brand/mark.svg" width="42" height="42" alt=""><b>Gavel <i>&amp;</i> Glove</b></a>
<a class="btn ghost" href="/checklists">Checklists</a><a class="btn red" href="/shop">For sale</a></header>
<main>${o.body}</main>
<footer><a href="/">Home</a><a href="/shop">For sale</a><a href="/shop/players">By player</a><a href="/checklists">Heritage checklists</a><a href="/heritage">Our binders</a><a href="/wants">Want list</a><a href="/grade">Grade or skip</a><a href="https://www.instagram.com/gavel_and_glove/" rel="noopener">Instagram</a></footer>
${o.scripts || ""}</body></html>`;
  return new Response(html, { status: o.status || 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": `public, max-age=${o.maxAge ?? 300}`,
    "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self' https://cloudflareinsights.com; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    "x-frame-options": "DENY", "x-content-type-options": "nosniff", "strict-transport-security": "max-age=31536000" } });
}
