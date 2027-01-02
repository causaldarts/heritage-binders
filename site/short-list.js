// The short list: missing cards packed tight on a plain full screen, to screenshot or check against CollX.
// Used by /wants and /heritage.
// Opening it adds a step to the browser's history, so Back closes the list and stays on the page.
//   ggShortList.open([{ y, miss: [{ n, name, sp }] }], year, { onYear, onClose })   ggShortList.update(sets)
(function () {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const css = document.createElement("style");
  css.textContent = `#ggsl{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;border-radius:0;box-shadow:none;background:#fffdf7;color:#1f2a44;font:13px/1.3 "Barlow Condensed","Arial Narrow",Arial,sans-serif;overflow-y:auto}
#ggsl .in{max-width:900px;margin:0 auto;padding:8px 10px 24px}
#ggsl .hd{display:flex;align-items:center;gap:8px}
#ggsl h2{flex:1;margin:0;padding:0;font:700 20px/1.1 "Barlow Condensed","Arial Narrow",Arial,sans-serif;letter-spacing:.01em;text-transform:none;color:#1f3a5f}
#ggsl h2 small{font-weight:600;font-size:15px;color:#b23a2e;white-space:nowrap}
#ggsl button{font:600 14px/1 "Barlow Condensed","Arial Narrow",Arial,sans-serif;color:#1f3a5f;background:#fffdf7;border:1px solid #b9a77f;border-radius:0;min-height:40px;min-width:40px;padding:0 11px;cursor:pointer}
#ggsl button+button{margin-left:-1px}
#ggsl button[aria-pressed=true]{background:#1f3a5f;border-color:#1f3a5f;color:#fff8ec}
#ggsl button:focus-visible{outline:3px solid #d4a53a;outline-offset:1px;position:relative}
#ggsl .ct{display:flex;flex-wrap:wrap;gap:6px 10px;margin:6px 0 8px}
#ggsl .ct>div{display:flex}
#ggsl ul{list-style:none;margin:0;padding:0}
#ggsl .names{columns:165px;column-gap:14px}
#ggsl .names+.names{border-top:1px solid #d3c39f;margin-top:4px;padding-top:4px}
#ggsl .names li{display:flex;gap:6px;break-inside:avoid;font-size:14.5px;line-height:18px;white-space:nowrap}
#ggsl .names b{flex:0 0 26px;text-align:right;color:#1f3a5f}
#ggsl .names span{overflow:hidden;text-overflow:ellipsis}
#ggsl .nums{display:grid;grid-template-columns:repeat(auto-fill,minmax(34px,1fr));font-weight:600;font-size:16px;line-height:20px;text-align:center;border-top:1px solid #d3c39f;padding:2px 0 3px}
#ggsl .sp b,#ggsl .nums .sp{background:#f0cf7c;color:#2a1f05}
#ggsl .ft{margin:8px 0 0;font-size:13px;color:#6f6553}
#ggsl .ft i{display:inline-block;width:11px;height:11px;background:#f0cf7c;vertical-align:-1px}`;
  document.head.appendChild(css);

  const KEY = "gg-short-list";
  let pushed = false, sets = [], year = 0, opts = {}, dlg = null, how = "names", kind = "all";
  try { if (localStorage.getItem(KEY) === "nums") how = "nums"; } catch (e) {}
  const group = (label, attr, list, on) => `<div role="group" aria-label="${label}">${list.map(([k, t]) => `<button type="button" data-${attr}="${k}" aria-pressed="${String(k) === String(on)}">${t}</button>`).join("")}</div>`;

  function draw() {
    const s = sets.find((x) => x.y === year) || sets[0];
    if (!s) { dlg.close(); return; }
    year = s.y;
    const sps = s.miss.some((c) => c.sp);
    const f = sps ? kind : "all", rows = s.miss.filter((c) => f === "all" || (f === "sp") === !!c.sp);
    let list;
    if (how === "names") {        // blocks of 50, so one phone screenshot holds a run of numbers, not the tops of two long columns
      const li = rows.map((c) => `<li${c.sp ? ' class="sp"' : ""}><b>${c.n}</b><span>${esc(c.name)}</span></li>`);
      list = "";
      for (let i = 0; i < li.length; i += 50) list += `<ul class="names">${li.slice(i, i + 50).join("")}</ul>`;
    }
    else {                       // a new block for each hundred, so a number is quick to find
      const by = new Map();
      for (const c of rows) { const h = Math.floor((c.n - 1) / 100); by.has(h) ? by.get(h).push(c) : by.set(h, [c]); }
      list = [...by.values()].map((g) => `<ul class="nums">${g.map((c) => `<li${c.sp ? ' class="sp"' : ""}>${c.n}</li>`).join("")}</ul>`).join("");
    }
    dlg.innerHTML = `<div class="in"><div class="hd"><h2 id="ggslT">${s.y} Topps Heritage <small>need ${rows.length}${f === "all" ? "" : f === "sp" ? " SPs" : " base"}</small></h2><button type="button" data-x aria-label="Close the short list">Close</button></div>
<div class="ct">${sets.length > 1 ? group("Year", "y", sets.map((x) => [x.y, x.y]), year) : ""}${group("Show as", "how", [["names", "Names"], ["nums", "Numbers"]], how)}${sps ? group("Which cards", "kind", [["all", "All"], ["base", "Base"], ["sp", "SP"]], f) : ""}</div>
${rows.length ? list : "<p>None missing.</p>"}<p class="ft">${rows.some((c) => c.sp) ? "<i></i> short print · " : ""}${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</p></div>`;
  }
  function make() {
    dlg = document.createElement("dialog"); dlg.id = "ggsl"; dlg.setAttribute("aria-labelledby", "ggslT");
    document.body.appendChild(dlg);
    dlg.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      if ("x" in b.dataset) { dlg.close(); return; }
      if (b.dataset.y) { year = +b.dataset.y; dlg.scrollTop = 0; if (opts.onYear) opts.onYear(year); }
      if (b.dataset.kind) kind = b.dataset.kind;
      if (b.dataset.how) { how = b.dataset.how; try { localStorage.setItem(KEY, how); } catch (err) {} }
      const [a, v] = Object.entries(b.dataset)[0];
      draw();
      const again = dlg.querySelector(`[data-${a}="${v}"]`); if (again) again.focus({ preventScroll: true });   // drawing again replaced the pressed button
    });
    dlg.addEventListener("close", () => {
      document.documentElement.style.overflow = "";
      if (pushed) { pushed = false; history.back(); }              // closed with the button: take our step out of the history
      if (opts.onClose) opts.onClose();
    });
    addEventListener("popstate", () => { if (pushed) { pushed = false; dlg.close(); } });   // the phone's Back button closes the list
  }
  window.ggShortList = {
    open(list, y, o) {
      if (!dlg) make();
      sets = list; year = y; opts = o || {}; kind = "all";
      draw(); document.documentElement.style.overflow = "hidden"; dlg.showModal(); dlg.scrollTop = 0;
      if (!pushed) try { history.pushState({ ggsl: 1 }, ""); pushed = true; } catch (e) {}
    },
    update(list) { if (dlg && dlg.open) { sets = list; draw(); } },
  };
})();
