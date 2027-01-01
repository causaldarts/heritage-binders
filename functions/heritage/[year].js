// /heritage/2024: the public checklist of one Topps Heritage set, where a visitor can tick the cards they own
// (site/checklist.js keeps the ticks in their browser). /heritage/2024?binder is the share link for our own binder:
// link previews read its progress, and people are sent straight on to the binder itself (/heritage#y2024).
import { getDoc } from "../_lib/auth.js";
import { FACTS, FIRST, LAST, KNOWN_FOR, checklist, ranges } from "../_lib/heritage.js";
import { ORIGIN, esc, page } from "../_lib/page.js";

async function notFound(env, request) {
  const r = await env.ASSETS.fetch(new URL("/404.html", request.url)).catch(() => null);
  return new Response(r && r.ok ? await r.text() : "Not found", { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
}
async function owned(env, y) {
  try {
    const d = await getDoc(env, y === 2026 ? "binder/collection" : "binder/collection-" + y);
    return Object.values(d?.owned || {}).filter((v) => v === true).length;
  } catch { return 0; }
}

export async function onRequestGet({ params, env, request }) {
  const y = +params.year;
  if (!/^\d{4}$/.test(params.year) || y < FIRST || y > LAST) return notFound(env, request);
  const total = FACTS[y][0], have = await owned(env, y);
  return new URL(request.url).searchParams.has("binder") ? share(y, total, have) : list(y, total, have, await checklist(env, request, y));
}

const CSS = `
.have{position:sticky;top:0;z-index:4;background:var(--grain),var(--stock);border:2px solid var(--navy);padding:10px 12px;margin:0 0 18px;display:grid;gap:9px}
.have .line{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;font:700 1.25rem/1.1 var(--cond);color:var(--navy)}
.have .line small{font:400 .88rem var(--body);color:var(--muted)}
.bar{height:10px;border:1.5px solid var(--navy);background:#fffdf6}.bar i{display:block;height:100%;width:0;background:var(--green)}
.have .tools{display:flex;flex-wrap:wrap;gap:6px}.have .tools input{flex:1 1 150px}
.quick{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 18px}.quick input{flex:1 1 220px;max-width:380px}.quick label{flex-basis:100%;font-weight:600}
#said{flex-basis:100%;margin:0}
.hun{margin:0 0 20px}
.hun h2{display:flex;align-items:end;gap:10px;margin:0 0 4px}.hun h2 button{margin:0 0 4px auto;font:600 .85rem var(--cond);letter-spacing:.06em;text-transform:uppercase;background:none;border:0;color:var(--red);cursor:pointer;padding:6px}
.cards{list-style:none;margin:0;padding:0;columns:290px;column-gap:22px}
.cards li{display:flex;align-items:center;gap:8px;break-inside:avoid;border-bottom:1px dotted var(--line-2);font-size:.95rem}
.cards label{flex:1;min-width:0;display:flex;align-items:center;gap:8px;padding:7px 0;cursor:pointer}
.cards input{width:20px;height:20px;margin:0;accent-color:var(--green);flex:none}
.cards b{flex:0 0 30px;text-align:right;font:700 1.05rem var(--cond);color:var(--navy)}
.cards span{min-width:0;line-height:1.25}.cards small{display:block;font-size:.78rem;color:var(--muted)}
.cards em{font:700 .7rem var(--cond);letter-spacing:.06em;background:var(--mustard);color:#2a1f05;padding:0 4px;margin-left:5px}
.cards em.r{background:var(--navy);color:#fff8ec}
.cards li>a{font:600 .85rem var(--cond);letter-spacing:.04em;padding:8px 2px;white-space:nowrap}
.cards li>a.ours{color:var(--red);background:#fff;border:1px solid var(--red);padding:2px 6px;text-decoration:none}
.cards li:has(:checked){background:rgba(47,93,70,.1)}
.pgs{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:16px}
.pg{background:#26344a;padding:10px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;align-content:start}
.slot{aspect-ratio:5/7;display:flex;align-items:center}
.pk{position:relative;width:100%;aspect-ratio:5/7;border:1px dashed rgba(251,246,234,.45);background:rgba(251,246,234,.07);color:#e9e0c9;padding:6px 4px;font:600 .9rem/1.12 var(--cond);text-align:center;cursor:pointer;display:flex;flex-direction:column;justify-content:center;gap:4px;border-radius:0;overflow:hidden;background-repeat:no-repeat}
.pk b{font-size:1.25rem}.pk[aria-pressed=true]{border:1px solid #fbf6ea;background-color:var(--paper);color:var(--ink)}
.pk.card::before{content:"";position:absolute;inset:4px;border:1.5px solid var(--red);pointer-events:none}
.pk.shot>*{position:absolute;opacity:0}
.turn{display:flex;gap:10px;align-items:center;justify-content:center;margin:0 0 14px;font:600 1.05rem var(--cond)}
@media (max-width:560px){.have{margin-inline:-16px;border-inline:0}}
@media print{body>header,body>footer,.have,.quick,.row,.cards li>a,#sale{display:none}}
`;

function list(y, total, have, { teams, cards }) {
  const [, sp, rc, last] = FACTS[y];
  const spAt = ranges(cards.filter((c) => c[3]).map((c) => c[0]));
  const nums = new Set(cards.map((c) => c[0])), gaps = [];
  for (let n = 1; n <= last; n++) if (!nums.has(n)) gaps.push(n);
  const facts = [
    `All ${total} cards on our ${y} Topps Heritage checklist${last >= 720 ? `, with the High Number series at #501-${last}` : ""}. The cards wear the ${y - 49} Topps design.`,
    `${sp} are short prints${spAt ? ` (${spAt})` : ", spread through the set and marked SP"}, and ${rc} are marked as rookies.`,
    gaps.length ? `Numbers not on this list: ${ranges(gaps)}.` : "",
    KNOWN_FOR[y] ? `Known for: ${KNOWN_FOR[y]}.` : "",
  ].filter(Boolean).join(" ");
  const by = new Map();
  for (const c of cards) { const h = Math.floor((c[0] - 1) / 100); by.has(h) ? by.get(h).push(c) : by.set(h, [c]); }
  const row = (c) => `<li data-n="${c[0]}"><label><input type="checkbox"><b>${c[0]}</b><span>${esc(c[1])}${c[3] ? "<em>SP</em>" : ""}${c[4] ? '<em class="r">RC</em>' : ""}<small>${esc(teams[c[2]] || "")}</small></span></label></li>`;
  const near = [y - 1, y + 1].filter((x) => x >= FIRST && x <= LAST).map((x) => `<a class="btn ghost" href="/heritage/${x}">${x} checklist</a>`).join("");
  return page({
    title: `${y} Topps Heritage Checklist: all ${total} cards, short prints and rookies`,
    desc: `The full ${y} Topps Heritage baseball checklist: ${total} cards with teams, ${sp} short prints and ${rc} rookies marked. Tick off the cards you own and see what you still need.`,
    path: "/heritage/" + y, css: CSS, attrs: ` data-year="${y}"`,
    scripts: `<script src="/ebay-find.js?v=d37ceb61"></script><script src="/checklist.js?v=e5ea501c"></script>`,
    body: `<p class="kick"><a href="/checklists">Topps Heritage checklists</a></p><h1>${y} Topps Heritage checklist</h1>
<p class="lead">${esc(facts)}</p>
<div class="row"><a class="btn" href="/heritage#y${y}">Flip through our binder${have ? ` (${have} of ${total})` : ""}</a>${near}</div>
<section id="sale" hidden><h2><span id="saleT"></span></h2><ul class="sale" id="saleList"></ul></section>
<h2><span>Your ${y} binder</span></h2>
<p class="note">Tick the cards you own. Your ticks stay in this browser and aren't sent to us. <a href="/checklists#move">Move them to another phone or computer</a>.</p>
<form class="quick" id="quick" autocomplete="off" hidden><label for="nums">Have a lot of them? Type the numbers.</label><input type="text" id="nums" placeholder="1-100, 104, 212-230"><button class="btn" type="submit" value="1">I have these</button><button class="btn ghost" type="submit" value="">Untick these</button><p class="note" id="said" role="status"></p></form>
<div class="have" id="have" hidden><div class="line"><span id="count"></span><small id="left"></small></div><div class="bar"><i id="fill"></i></div>
<div class="tools"><button type="button" class="chip" data-show="all" aria-pressed="true">All</button><button type="button" class="chip" data-show="need" aria-pressed="false">Need</button><button type="button" class="chip" data-show="sp" aria-pressed="false">SP</button><button type="button" class="chip" data-show="rc" aria-pressed="false">Rookies</button><button type="button" class="chip" id="pages" aria-pressed="false">Binder pages</button><button type="button" class="chip" id="copy">Copy my needs</button><input type="search" id="q" placeholder="Player or team" aria-label="Search this checklist"></div></div>
<div id="list">${[...by].map(([h, g]) => `<section class="hun"><h2><span>${g[0][0]} to ${g.at(-1)[0]}</span><button type="button" data-all hidden>Tick all</button></h2><ul class="cards">${g.map(row).join("")}</ul></section>`).join("")}</div>
<div id="binder" hidden></div><p class="note" id="none" hidden>No cards match that.</p>`,
  });
}

function share(y, total, have) {
  const pct = Math.floor((100 * have) / total);
  const title = `${y} Topps Heritage binder · Gavel & Glove`;
  const desc = have ? `${have} of ${total} cards in the binder (${pct}%). Flip through it, card by card.` : `All ${total} cards of ${y} Topps Heritage, in a virtual binder.`;
  const target = "/heritage#y" + y;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:site_name" content="Gavel &amp; Glove">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${ORIGIN}/heritage/${y}?binder">
<meta property="og:image" content="${ORIGIN}/brand/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="${ORIGIN}/heritage/${y}">
<link rel="icon" href="/brand/favicon.svg" type="image/svg+xml">
<script>location.replace(${JSON.stringify(target)})</script>
<noscript><meta http-equiv="refresh" content="0;url=${esc(target)}"></noscript>
</head><body style="font-family:sans-serif;background:#f2e8d2;color:#1f3a5f;padding:40px;text-align:center">
<p><a href="${esc(target)}">Open the ${y} Topps Heritage binder</a></p></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });
}
