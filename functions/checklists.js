// /checklists: every Topps Heritage checklist, and the visitor's own binder across all of them (site/checklist.js).
import { FACTS, YEARS, KNOWN_FOR } from "./_lib/heritage.js";
import { esc, page } from "./_lib/page.js";

const CSS = `
.sets{list-style:none;margin:0;padding:0;border-top:1px solid var(--line-2)}
.sets a{display:grid;grid-template-columns:74px 1fr auto;gap:2px 14px;align-items:baseline;padding:10px 4px;border-bottom:1px dotted var(--line-2);text-decoration:none;color:inherit}
.sets a:hover b{color:var(--red)}
.sets b{font:700 1.9rem/1 var(--cond);color:var(--navy)}
.sets small{display:block;color:var(--muted);font-size:.88rem}
.sets em{font:700 1.15rem var(--cond);color:var(--green);text-align:right}
.totals{font:700 1.5rem/1.15 var(--cond);color:var(--navy);margin:0 0 14px}
#linkBox{width:100%;max-width:520px;margin-top:10px}
`;

export function onRequestGet() {
  const total = YEARS.reduce((n, y) => n + FACTS[y][0], 0);
  return page({
    title: "Topps Heritage Checklists, 2001 to 2026 · Gavel & Glove",
    desc: `Free checklists for all ${YEARS.length} Topps Heritage baseball sets, ${total.toLocaleString("en-US")} cards, with short prints and rookies marked. Tick off the cards you own and see what you still need.`,
    path: "/checklists", css: CSS, attrs: ' data-sizes="' + esc(JSON.stringify(Object.fromEntries(YEARS.map((y) => [y, [FACTS[y][0], FACTS[y][3]]])))) + '"',
    scripts: `<script src="/ebay-find.js?v=d37ceb61"></script><script src="/checklist.js?v=e5ea501c"></script>`,
    body: `<h1>Topps Heritage checklists</h1>
<p class="lead">Every Topps Heritage baseball set from 2001 to 2026: ${total.toLocaleString("en-US")} cards, with short prints and rookies marked. Open a year and tick the cards you own to keep your own binder here. There's nothing to sign up for.</p>
<div class="row" id="moved" role="status" hidden></div>
<section id="mine" hidden><h2><span>Your binder</span></h2><p class="totals" id="totals"></p></section>
<section id="sale" hidden><h2><span id="saleT"></span></h2><ul class="sale" id="saleList"></ul></section>
<h2><span>Every set</span></h2>
<ul class="sets">${YEARS.map((y) => `<li><a href="/heritage/${y}"><b>${y}</b><span>${FACTS[y][0]} cards, ${FACTS[y][1]} short prints<small>${y - 49} design${KNOWN_FOR[y] ? " · " + esc(KNOWN_FOR[y]) : ""}</small></span><em data-y="${y}"></em></a></li>`).join("")}</ul>
<section id="move"><h2><span>Keep your binder safe</span></h2>
<p class="note">Your ticks live only in this browser. Some browsers, Safari included, can clear a site's saved data when you haven't visited for a while. Copy your binder link and keep it in your notes: opening it on any phone or computer brings your ticks back.</p>
<div class="row"><button type="button" class="btn" id="link">Copy my binder link</button><input type="text" id="linkBox" readonly hidden aria-label="Your binder link"></div></section>`,
  });
}
