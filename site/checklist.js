// The visitor's own Heritage binder, kept in this browser: ticks on /heritage/<year>, totals on /checklists,
// the missing cards we have for sale on both, and a link that carries every tick to another device.
// Saved as { "2024": [1, 2, 7], ... }.
(() => {
  const KEY = "gg-my-binder", $ = (id) => document.getElementById(id), body = document.body.dataset;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const load = () => { try { const d = JSON.parse(localStorage.getItem(KEY)); return d && typeof d === "object" && !Array.isArray(d) ? d : {}; } catch (e) { return {}; } };
  const of = (d, y) => new Set(Array.isArray(d[y]) ? d[y] : []);
  // One year at a time over a fresh read, so two open tabs don't undo each other.
  function save(y, set) {
    const d = load();
    if (set.size) d[y] = [...set].sort((a, b) => a - b); else delete d[y];
    try { localStorage.setItem(KEY, JSON.stringify(d)); return true; } catch (e) { return false; }
  }
  async function copy(text, btn) {
    const was = btn.textContent; let ok = true;
    try { await navigator.clipboard.writeText(text); } catch (e) { ok = false; }
    btn.textContent = ok ? "Copied" : "Couldn't copy"; setTimeout(() => { btn.textContent = was; }, 2000);
    return ok;
  }

  // ---- cards we have for sale ----
  let forSale = [];
  const cheapest = (a, b) => a.price - b.price;
  function showSale(items, title, year) {
    $("sale").hidden = !items.length; if (!items.length) return;
    $("saleT").textContent = title;
    $("saleList").innerHTML = items.slice(0, 24).map((i) => `<li><a href="${esc(i.url)}" rel="noopener" target="_blank"><span class="ph">${i.image ? `<img src="/api/img?u=${encodeURIComponent(i.image)}" alt="" loading="lazy">` : ""}<span class="p">$${Number(i.price || 0).toFixed(2)}</span></span><span class="n">${year ? "" : i.y + " "}#${i.n} ${esc(i.name)}<small>${esc(i.kind || "Base card")}${i.auction ? " · auction" : ""}</small></span></a></li>`).join("");
  }
  const getSale = (then) => fetch("/api/heritage-sale").then((r) => (r.ok ? r.json() : { items: [] })).then((d) => { forSale = (d.items || []).sort(cheapest); then(); }).catch(() => {});

  if (body.year) yearPage(body.year); else if (body.sizes) hub(JSON.parse(body.sizes));

  function yearPage(y) {
    const rows = [...document.querySelectorAll("#list li")].map((el) => ({ el, n: +el.dataset.n, box: el.querySelector("input"), name: el.querySelector("span").firstChild.textContent,
      team: el.querySelector("small").textContent, sp: !!el.querySelector("em:not(.r)"), rc: !!el.querySelector("em.r") }));
    const text = new Map(rows.map((r) => [r, fold(r.n + " " + r.name + " " + r.team)]));
    const byN = new Map(rows.map((r) => [r.n, r]));
    let mine, show = "all", set = null, at = 0, stored = true;
    function fold(s) { return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
    const read = () => { mine = new Set([...of(load(), y)].filter((n) => byN.has(n))); };

    function links() {     // the cheapest one of ours, or an eBay search, on each missing card
      const ours = new Map(); for (const i of forSale) if (String(i.y) === y && !ours.has(i.n)) ours.set(i.n, i);
      for (const r of rows) {
        const old = r.el.querySelector(":scope > a"), o = ours.get(r.n);
        if (mine.has(r.n)) { if (old) old.remove(); continue; }
        const href = o ? o.url : ggFind(y, r.n, r.name);
        if (old && old.getAttribute("href") === href) continue;
        const a = document.createElement("a"); a.href = href; a.target = "_blank"; a.rel = "noopener nofollow";
        a.textContent = o ? "$" + Number(o.price).toFixed(2) + " here" : "eBay"; if (o) a.className = "ours";
        a.setAttribute("aria-label", o ? `#${r.n} ${r.name} is for sale here, $${Number(o.price).toFixed(2)}` : `Find #${r.n} ${r.name} on eBay`);
        if (old) old.replaceWith(a); else r.el.append(a);
      }
      const here = forSale.filter((i) => String(i.y) === y && !mine.has(i.n));
      showSale(here, mine.size ? "You need these, and we have them" : "In our shop from this set", y);
    }
    const matches = (r, words) => (show === "all" || (show === "need" ? !mine.has(r.n) : r[show])) && words.every((w) => text.get(r).includes(w));
    function filter() {
      const words = fold($("q").value).split(/\s+/).filter(Boolean); let any = false;
      for (const r of rows) { const on = matches(r, words); r.el.hidden = !on; any = any || on; }
      for (const s of document.querySelectorAll(".hun")) {
        const seen = [...s.querySelectorAll("li:not([hidden])")];
        s.hidden = !seen.length;
        s.querySelector("[data-all]").textContent = seen.length && seen.every((l) => mine.has(+l.dataset.n)) ? "Untick all" : "Tick all";
      }
      $("none").hidden = any || !$("binder").hidden;
    }
    function draw() {
      for (const r of rows) r.box.checked = mine.has(r.n);
      const need = rows.length - mine.size, sps = rows.filter((r) => r.sp && !mine.has(r.n)).length;
      $("count").textContent = mine.size + " of " + rows.length;
      $("left").textContent = !stored ? "This browser isn't letting us save your ticks." : !mine.size ? "Nothing ticked yet" : !need ? "Set complete!" : `${need} to go` + (sps ? `, ${sps} of them short prints` : "");
      $("fill").style.width = (100 * mine.size) / rows.length + "%";
      filter(); links(); if (!$("binder").hidden) pages();
    }
    const change = (nums, have) => { read(); for (const n of nums) have ? mine.add(n) : mine.delete(n); stored = save(y, mine); draw(); };

    $("list").addEventListener("change", (e) => { const li = e.target.closest("li"); if (li) change([+li.dataset.n], e.target.checked); });
    $("list").addEventListener("click", (e) => {
      const b = e.target.closest("[data-all]"); if (!b) return;
      change([...b.closest(".hun").querySelectorAll("li:not([hidden])")].map((l) => +l.dataset.n), b.textContent === "Tick all");
    });
    $("quick").addEventListener("submit", (e) => {
      e.preventDefault();
      const have = !e.submitter || !!e.submitter.value, nums = new Set(), bad = [];
      for (const p of $("nums").value.replace(/\s*[-–]\s*/g, "-").split(/[\s,;#]+/).filter(Boolean)) {
        const m = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(p), from = m && +m[1], to = m && +(m[2] || m[1]), hit = m ? rows.filter((r) => r.n >= from && r.n <= to) : [];
        hit.length ? hit.forEach((r) => nums.add(r.n)) : bad.push(p);
      }
      if (nums.size) change(nums, have);
      $("said").textContent = (nums.size ? `${have ? "Ticked" : "Unticked"} ${nums.size} card${nums.size === 1 ? "" : "s"}.` : "") + (bad.length ? ` Not on this checklist: ${bad.join(", ")}.` : "") || "Type card numbers, such as 1-100, 104.";
      if (nums.size && !bad.length) $("nums").value = "";
    });
    document.querySelectorAll("[data-show]").forEach((b) => b.addEventListener("click", () => {
      show = b.dataset.show; document.querySelectorAll("[data-show]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      if (!$("binder").hidden) flip(false); filter();
    }));
    $("q").addEventListener("input", () => { if (!$("binder").hidden) flip(false); filter(); });
    $("copy").addEventListener("click", (e) => copy(`${y} Topps Heritage, cards I need (${rows.length - mine.size} of ${rows.length})\n` + rows.filter((r) => !mine.has(r.n)).map((r) => `#${r.n} ${r.name}${r.sp ? " (SP)" : ""}`).join("\n"), e.currentTarget));

    // ---- nine-pocket pages: a ticked card fills its pocket, with its photo where the site has one (2024 on) ----
    function photos(d) {
      const shot = new Map(), dir = "/" + d.photoDir, land = d.land || [], lr = Math.max(1, Math.ceil(land.length / 5));
      (d.port || []).forEach((n, k) => shot.set(n, `background-image:url(${dir}/p${Math.floor(k / 10)}.webp);background-size:1000% 100%;background-position:${((k % 10) / 9) * 100}% 0`));
      land.forEach((n, k) => shot.set(n, `background-image:url(${dir}/land.webp);background-size:500% ${lr * 100}%;background-position:${((k % 5) / 4) * 100}% ${lr > 1 ? (Math.floor(k / 5) / (lr - 1)) * 100 : 0}%;aspect-ratio:7/5`));
      return shot;
    }
    function pages() {
      const wide = innerWidth > 700 ? 2 : 1, count = Math.ceil(rows.length / 9); at = Math.max(0, Math.min(at, count - 1)); if (wide === 2) at -= at % 2;
      const one = (p) => `<div class="pg">${rows.slice(p * 9, p * 9 + 9).map((r) => { const on = mine.has(r.n), s = on && set && set.get(r.n);
        return `<div class="slot"><button type="button" class="pk${s ? " shot" : on ? " card" : ""}" data-p="${r.n}" aria-pressed="${on}"${s ? ` style="${s}"` : ""}><b>${r.n}</b><span>${esc(r.name)}</span></button></div>`; }).join("")}</div>`;
      $("binder").innerHTML = `<div class="turn"><button type="button" class="btn" data-turn="${-wide}"${at ? "" : " disabled"} aria-label="Previous page">‹</button><span>Page ${at + 1}${wide === 2 && at + 1 < count ? " and " + (at + 2) : ""} of ${count}</span><button type="button" class="btn" data-turn="${wide}"${at + wide < count ? "" : " disabled"} aria-label="Next page">›</button></div><div class="pgs">${one(at)}${wide === 2 && at + 1 < count ? one(at + 1) : ""}</div><p class="note">Tap a pocket to add or remove that card.</p>`;
    }
    function flip(on) {
      $("binder").hidden = !on; $("list").hidden = on; $("pages").setAttribute("aria-pressed", String(on)); $("none").hidden = true;
      if (!on) return;
      pages();
      if (+y >= 2024 && !set) {
        const s = document.createElement("script"); s.src = "/sets/" + y + ".js";
        s.onload = () => { set = photos(window.HERITAGE_SETS[y]); if (!$("binder").hidden) pages(); }; document.head.append(s);
      }
    }
    $("pages").addEventListener("click", () => { const on = $("binder").hidden; flip(on); if (!on) filter(); });
    $("binder").addEventListener("click", (e) => {
      const t = e.target.closest("[data-turn]"), p = e.target.closest("[data-p]");
      if (t) { at += +t.dataset.turn; pages(); const again = $("binder").querySelector(`[data-turn="${t.dataset.turn}"]`); if (again) again.focus({ preventScroll: true }); }
      if (p) { const n = +p.dataset.p; change([n], !mine.has(n)); const again = $("binder").querySelector(`[data-p="${n}"]`); if (again) again.focus({ preventScroll: true }); }
    });
    addEventListener("resize", () => { if (!$("binder").hidden) pages(); });
    addEventListener("storage", (e) => { if (e.key === KEY) { read(); draw(); } });
    addEventListener("pageshow", (e) => { if (e.persisted) { read(); draw(); } });

    for (const el of [$("have"), $("quick"), ...document.querySelectorAll("[data-all]")]) el.hidden = false;
    read(); draw(); getSale(links);
  }

  // ---- the link: each year as a row of bits, one per card number ----
  function pack(d) {
    return Object.keys(d).filter((y) => of(d, y).size).map((y) => {
      const bits = new Uint8Array(Math.ceil((Math.max(...d[y]) + 1) / 8)); for (const n of d[y]) bits[n >> 3] |= 1 << (n & 7);
      return y + "." + btoa(String.fromCharCode(...bits)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }).join("~");
  }
  function unpack(s, sizes) {
    const d = {};
    for (const part of s.split("~")) {
      const [y, b] = part.split("."); if (!sizes[y] || !b) continue;
      let raw; try { raw = atob(b.replace(/-/g, "+").replace(/_/g, "/")); } catch (e) { continue; }
      const list = []; for (let n = 1; n <= sizes[y][1]; n++) if (raw.charCodeAt(n >> 3) & (1 << (n & 7))) list.push(n);
      if (list.length) d[y] = list;
    }
    return d;
  }
  function hub(sizes) {
    function draw() {
      const d = load(), years = Object.keys(sizes).filter((y) => of(d, y).size).sort((a, b) => b - a);
      document.querySelectorAll("[data-y]").forEach((el) => { const n = of(d, el.dataset.y).size; el.textContent = n ? `${n} of ${sizes[el.dataset.y][0]}` : ""; });
      const have = years.reduce((n, y) => n + of(d, y).size, 0);
      $("mine").hidden = !years.length; $("link").disabled = !years.length;
      $("totals").textContent = `${have.toLocaleString()} card${have === 1 ? "" : "s"} across ${years.length} set${years.length === 1 ? "" : "s"}`;
      const need = forSale.filter((i) => years.includes(String(i.y)) && !of(d, i.y).has(i.n));
      showSale(years.length ? need : forSale, years.length ? "You need these, and we have them" : "Heritage cards in our shop");
    }
    const m = /^#b=(.+)$/.exec(location.hash);
    if (m) {
      const got = unpack(m[1], sizes), n = Object.values(got).reduce((a, l) => a + l.length, 0);
      const clear = () => history.replaceState(null, "", location.pathname);
      $("moved").hidden = false;
      if (!n) { $("moved").textContent = "That binder link is incomplete. Copy it again from the other device."; clear(); }
      else {
        $("moved").innerHTML = `<span>This link holds ${n.toLocaleString()} ticked card${n === 1 ? "" : "s"}.</span><button type="button" class="btn" id="take">Add them to this browser</button>`;
        $("take").onclick = () => {
          const d = load(), ok = Object.keys(got).every((y) => save(y, new Set([...of(d, y), ...got[y]])));
          $("moved").textContent = ok ? "Added. Your binder is on this device now." : "This browser isn't letting us save your ticks."; if (ok) clear(); draw();
        };
      }
    }
    $("link").addEventListener("click", async (e) => {
      const url = location.origin + "/checklists#b=" + pack(load());
      if (!(await copy(url, e.currentTarget))) { $("linkBox").hidden = false; $("linkBox").value = url; $("linkBox").select(); }
    });
    addEventListener("storage", (e) => { if (e.key === KEY) draw(); });
    addEventListener("pageshow", (e) => { if (e.persisted) draw(); });
    draw(); getSale(draw);
  }
})();
