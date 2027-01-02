// Shared by every page: a slim "signed in" bar with links to each tool and Sign out, plus a few site-wide
// fixes (the `hidden` attribute always hides, bigger tap targets on phones). Loaded with <script defer>.
// Who is signed in comes from this browser's saved sign-ins (owner, friend or guest). The server is asked
// once per tab session whether a saved sign-in still works; if it doesn't, the sign-in is dropped and
// /signin explains why. Private /c/<link> pages show no bar (they have no sign-in).
(function () {
  const OWNER = "heritage-owner-token", FRIEND = "gg-friend-token", NAME = "gg-friend-name", NOTE = "gg-signin-note";
  const get = (k) => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };
  const drop = (...ks) => { try { ks.forEach((k) => localStorage.removeItem(k)); } catch (e) {} };
  const ownerLive = (t) => +String(t).split(".")[0] > Date.now();
  const friendLive = (t) => { const p = String(t).split("."); return (p[0] === "f" || p[0] === "g") && +p[2] > Date.now(); };

  const css = document.createElement("style");
  css.textContent = `[hidden]{display:none!important}
.gg-bar{display:flex;flex-wrap:wrap;align-items:center;gap:2px 4px;padding:4px 12px;background:#1f3a5f;color:#fbf6ea;font:600 13px/1.2 "Barlow Condensed","Arial Narrow",Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;position:relative;z-index:50}
.gg-bar b{color:#d4a53a;margin-right:6px;font-weight:700}
.gg-bar a,.gg-bar button{box-sizing:border-box;margin:0;color:#fbf6ea;text-decoration:none;background:none;border:0;font:inherit;letter-spacing:inherit;text-transform:inherit;padding:6px 8px;cursor:pointer;border-radius:2px;min-height:32px;display:inline-flex;align-items:center}
.gg-bar a:hover,.gg-bar button:hover{background:rgba(255,255,255,.12)}
.gg-bar a[aria-current]{background:#fbf6ea;color:#1f3a5f}
.gg-bar .gg-sp{flex:1}
.gg-bar .gg-in{box-shadow:inset 0 -3px #d4a53a}
.gg-bar button[aria-expanded=true]{background:#fbf6ea;color:#1f3a5f}
.gg-sub{flex-basis:100%;display:flex;flex-wrap:wrap;gap:2px 4px;border-top:1px solid rgba(255,255,255,.25);padding:3px 0}
@media (min-width:701px){.gg-bar{font-size:clamp(17px,1.55vw,21px);padding:8px 18px;gap:4px 8px}.gg-bar b{margin-right:10px}.gg-bar a,.gg-bar button{min-height:46px;padding:8px 14px}.gg-sub{padding:6px 0 2px}}
@media (max-width:700px){.gg-bar{padding:2px 4px;flex-wrap:nowrap;overflow-x:auto;white-space:nowrap;scrollbar-width:none}.gg-bar::-webkit-scrollbar{display:none}.gg-bar a,.gg-bar button{min-height:40px;padding:6px 7px}
  .gg-own{flex-wrap:wrap;overflow:visible}.gg-own>b{display:none}.gg-own>a,.gg-own>button{flex:1;justify-content:center;padding:6px 3px}.gg-sub a,.gg-sub button{flex:1 1 40%;min-height:44px;justify-content:flex-start;padding:6px 10px}
  .vtab,.tab,.chip,.f,.btn,a.btn,button.sm,.nav a,.nav button,.acts button,.acts a{min-height:44px}
  footer a{display:inline-block;padding:12px 4px}}
@media print{.gg-bar{display:none}}`;
  document.head.appendChild(css);

  // No bar on private /c/ links, or on the Heritage binder app (full-screen, with its own Home tab and sign-in).
  if (/^\/(c\/|heritage)/.test(location.pathname)) return;
  let role = "", name = "";
  const ot = get(OWNER), ft = get(FRIEND);
  if (ot && ownerLive(ot)) role = "owner";
  else if (ft && friendLive(ft)) { role = ft.startsWith("g.") ? "guest" : "friend"; name = get(NAME); }
  else if (ot || ft) { drop(OWNER, FRIEND, NAME); try { sessionStorage.setItem(NOTE, "expired"); } catch (e) {} }
  if (!role) return;

  const here = location.pathname.replace(/\.html$/, "").replace(/\/$/, "") || "/";
  const friendLinks = [["/", "Home"], ["/auctions", "Auction Watch"], ["/ranker", "Rankings"], ["/movers", "Risers and fallers"], ["/grade", "Grade"]].concat(role === "friend" ? [["/friend", "Your cards"]] : []);
  // The owner has many pages, so they sit in groups: tap a group and its pages open in a row under the bar.
  const GROUPS = [
    ["Buy", [["/auctions", "Auction Watch"], ["/ranker", "Prospect ranker"], ["/movers", "Risers and fallers"], ["/player", "Players"], ["/grade", "Grade or skip"]]],
    ["Sell", [["/shop", "For Sale"], ["/consign", "Consignments"]]],
    ["My cards", [["/collection", "Collection"], ["/heritage", "Heritage binders"], ["/wants", "Want list"]]],
    ["Settings", [["/security", "Security"], ["/", "Public homepage"]]],
  ];
  const bar = document.createElement("nav");
  bar.className = "gg-bar" + (role === "owner" ? " gg-own" : ""); bar.setAttribute("aria-label", "Signed-in menu");
  const who = document.createElement("b");
  who.textContent = role === "owner" ? "Owner" : (name ? name.split(" ")[0] : role === "guest" ? "Guest" : "Friend");
  bar.appendChild(who);
  const link = ([href, label], to) => {
    const a = document.createElement("a"); a.href = href; a.textContent = label;
    if (here === href) a.setAttribute("aria-current", "page");
    to.appendChild(a);
  };
  if (role === "owner") {
    link(["/today", "Today"], bar);
    const opened = [], shut = () => opened.forEach(([b, r]) => { b.setAttribute("aria-expanded", "false"); r.hidden = true; });
    GROUPS.forEach(([label, pages], i) => {
      const b = document.createElement("button"), row = document.createElement("div");
      b.type = "button"; b.textContent = label; b.setAttribute("aria-expanded", "false"); b.setAttribute("aria-controls", "gg-g" + i);
      if (pages.some(([h]) => h === here)) b.className = "gg-in";
      row.id = "gg-g" + i; row.className = "gg-sub"; row.hidden = true; pages.forEach((p) => link(p, row));
      b.onclick = () => { const open = row.hidden; shut(); row.hidden = !open; b.setAttribute("aria-expanded", String(open)); };
      opened.push([b, row]); bar.appendChild(b);
    });
    document.addEventListener("keydown", (e) => { if (e.key !== "Escape") return; const o = opened.find(([, r]) => !r.hidden); if (o) { shut(); o[0].focus(); } });
    document.addEventListener("click", (e) => { if (!bar.contains(e.target)) shut(); });
    opened.forEach(([, r]) => bar.appendChild(r));
  } else friendLinks.forEach((l) => link(l, bar));
  const sp = document.createElement("span"); sp.className = "gg-sp";
  const out = document.createElement("button"); out.type = "button"; out.textContent = "Sign out";
  out.onclick = () => { drop(OWNER, FRIEND, NAME); location.href = "/"; };
  // Sign out: at the end of the bar, or under Settings for the owner.
  if (role === "owner") bar.lastChild.appendChild(out); else bar.append(sp, out);
  const put = () => document.body.insertBefore(bar, document.body.firstChild);
  document.body ? put() : document.addEventListener("DOMContentLoaded", put);

  // Once per tab session: is the saved sign-in still accepted? (A changed password or a new code ends it.)
  const CHECK = "gg-signin-checked";
  try { if (sessionStorage.getItem(CHECK) === (role === "owner" ? ot : ft)) return; } catch (e) {}
  fetch("/api/me", { headers: { Authorization: "Bearer " + (role === "owner" ? ot : ft) } }).then((r) => {
    if (r.status === 401) {
      drop(role === "owner" ? OWNER : FRIEND, NAME);
      try { sessionStorage.setItem(NOTE, role === "owner" ? "owner-ended" : "code-ended"); } catch (e) {}
      bar.remove();
    } else if (r.ok) { try { sessionStorage.setItem(CHECK, role === "owner" ? ot : ft); } catch (e) {} }
  }).catch(() => {});
})();
