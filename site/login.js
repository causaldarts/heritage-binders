// Shared by every sign-in box and the Security page. Sends a password to the site; when two-step sign-in is on
// and the site asks for the 6-digit code, shows a small box for it and sends both. Returns the final Response.
//   ggLogin({ password, friends })      -> POST /api/login
//   ggConfirm(path, body, headers)      -> the same, for owner actions that ask for the password again
(function () {
  function askCode(msg) {
    return new Promise((done) => {
      const d = document.createElement("dialog");
      d.style.cssText = "border:2px solid #1f3a5f;background:#fbf6ea;color:#1f2a44;padding:20px;max-width:320px;width:calc(100% - 32px);font:1rem Barlow,Arial,sans-serif";
      d.innerHTML = '<form method="dialog"><label for="ggCode" style="display:block"></label>' +
        '<input id="ggCode" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required style="display:block;box-sizing:border-box;width:100%;margin:12px 0;padding:10px;font-size:1.4rem;letter-spacing:.25em;text-align:center;border:1px solid #bfad86;background:#fffdf6;color:inherit">' +
        '<div style="display:flex;gap:8px"><button type="button" style="flex:1;justify-content:center;min-height:44px;margin:0;padding:8px;background:transparent;color:#1f3a5f;border:1.5px solid #1f3a5f;font-size:1rem;cursor:pointer">Cancel</button>' +
        '<button style="flex:1;justify-content:center;min-height:44px;margin:0;padding:8px;background:#1f3a5f;color:#fff8ec;border:0;font-size:1rem;cursor:pointer">Continue</button></div></form>';
      d.querySelector("label").textContent = msg;
      let code = null;
      d.querySelector("form").onsubmit = () => { code = d.querySelector("input").value.replace(/\s/g, ""); };
      d.querySelector('button[type="button"]').onclick = () => d.close();
      d.onclose = () => { d.remove(); done(code); };
      document.body.append(d);
      d.showModal();
    });
  }
  window.ggConfirm = async function (path, body, headers) {
    let sent = body;
    for (;;) {
      const r = await fetch(path, { method: "POST", cache: "no-store", headers: Object.assign({ "Content-Type": "application/json" }, headers), body: JSON.stringify(sent) });
      if (r.ok) return r;
      const j = await r.clone().json().catch(() => ({}));
      if (!j.needCode) return r;
      const code = await askCode(j.error);
      if (!code) return r;
      sent = Object.assign({}, body, { code });
    }
  };
  window.ggLogin = (body) => window.ggConfirm("/api/login", body);
})();
