// The two-factor set-up flow, shared by the forced step after sign-in and the Security card under More.
// The QR code is drawn here in the browser from the link the server made, so the secret never goes to any outside service.
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const msg = (el, text, ok) => { el.innerHTML = text ? `<div class="msg ${ok ? 'ok' : ''}">${esc(text)}</div>` : ''; };
  const groups = (k) => k.replace(/(.{4})/g, '$1 ').trim();

  async function call(path, body) {
    const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'Something went wrong'); e.code = data.code; e.status = res.status; throw e; }
    return data;
  }

  // Draws the three steps (password, scan and confirm, save recovery codes) into `el`. Calls onDone() when finished.
  function enrol(el, { onDone } = {}) {
    const busy = (btn, on) => { btn.disabled = on; };

    function password() {
      el.innerHTML = `<p class="muted">Two-factor sign-in asks for a 6-digit code from an app on your phone each time you sign in, so a stolen password on its own is not enough.</p>
        <ol class="muted" style="padding-left:20px;margin:8px 0 0"><li>Install a free authenticator app: Google Authenticator, Microsoft Authenticator or Authy.</li><li>Scan the code we show next.</li><li>Type the 6 digits the app shows.</li></ol>
        <div class="tfMsg"></div>
        <label>Your password (so we know it is you)</label><input class="tfPw" type="password" autocomplete="current-password">
        <button class="primary cta tfGo" type="button">Continue</button>`;
      const go = el.querySelector('.tfGo'), m = el.querySelector('.tfMsg'), pw = el.querySelector('.tfPw');
      pw.focus();
      const run = async () => {
        busy(go, true);
        try { scan(await call('api/auth/2fa/start', { password: pw.value })); }
        catch (e) { msg(m, e.message); busy(go, false); }
      };
      go.onclick = run;
      pw.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } };
    }

    function scan(started) {
      let svg = '';
      try { const q = qrcode(0, 'M'); q.addData(started.uri); q.make(); svg = q.createSvgTag({ cellSize: 6, margin: 0, scalable: true }); } catch (e) { svg = ''; }
      el.innerHTML = `${svg ? `<div class="qrbox" role="img" aria-label="QR code to scan with your authenticator app">${svg}</div>` : ''}
        <p class="muted" style="text-align:center">Scan this with your authenticator app. On this phone? <a href="${esc(started.uri)}">Open it in your app</a>, or type this key in:</p>
        <div class="key">${esc(groups(started.secret))}</div>
        <div class="tfMsg"></div>
        <label>The 6-digit code the app shows now</label><input class="tfCode" inputmode="numeric" maxlength="7" autocomplete="one-time-code" placeholder="123 456">
        <button class="primary cta tfGo" type="button">Turn on</button>`;
      const go = el.querySelector('.tfGo'), m = el.querySelector('.tfMsg'), code = el.querySelector('.tfCode');
      code.focus();
      const run = async () => {
        busy(go, true);
        try { saved(await call('api/auth/2fa/enable', { code: code.value })); }
        catch (e) { msg(m, e.message); busy(go, false); }
      };
      go.onclick = run;
      code.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } };
    }

    function saved(done) {
      const codes = done.recovery_codes;
      el.innerHTML = `<div class="msg ok">Two-factor sign-in is on.</div>
        <h3 style="margin-top:14px">Save your recovery codes</h3>
        <p class="muted">If you lose your phone, each of these works once in place of a 6-digit code. They are shown only now. Keep them somewhere safe, not only on the same phone.</p>
        <div class="codes">${codes.map((c) => `<code>${esc(c)}</code>`).join('')}</div>
        <button class="ghost tfCopy" type="button">Copy all</button>
        <label style="display:flex;gap:10px;align-items:center;margin-top:16px"><input class="tfSaved" type="checkbox" style="width:auto"> I have saved these codes</label>
        <button class="primary cta tfDone" type="button" disabled>Continue</button>`;
      const copy = el.querySelector('.tfCopy'), box = el.querySelector('.tfSaved'), done_ = el.querySelector('.tfDone');
      copy.onclick = async () => { try { await navigator.clipboard.writeText(codes.join('\n')); copy.textContent = 'Copied'; } catch (e) { copy.textContent = 'Select the codes and copy them'; } };
      box.onchange = () => { done_.disabled = !box.checked; };
      done_.onclick = () => onDone && onDone();
    }

    password();
  }

  window.TwoFA = { enrol, call, esc, msg };
})();
