// Decides what the first screen is: set-up (nobody exists yet), sign-in, or the app itself.
// app.js is only loaded after a successful sign-in, so a signed-out phone never runs the billing screens.
(async () => {
  const $ = (id) => document.getElementById(id);
  const msg = (el, text) => { el.innerHTML = text ? `<div class="msg">${text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])}</div>` : ''; };
  const post = async (path, body) => {
    const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) { const e = new Error(data.error || 'Something went wrong'); e.code = data.code; throw e; }
    return data;
  };
  const start = (user) => {
    window.me = user;
    document.body.classList.remove('locked');
    document.body.classList.toggle('admin', user.role === 'admin');
    const s = document.createElement('script');
    s.src = 'app.js';
    document.body.appendChild(s);
  };

  // After a sign-in: if a new password or two-factor is still required, that comes first, and the billing screens do not load until it is done.
  const afterSignIn = async () => {
    const me = await fetch('api/auth/me').then((r) => r.json());
    if (!me.user) return location.reload();
    if (me.user.must_change_password) return gate('password');
    if (me.two_factor && me.two_factor.required && !me.two_factor.enabled) return gate('enrol');
    start(me.user);
  };
  function gate(kind) {
    fetch('api/brand').then((r) => r.json()).then((b) => Theme.apply(b)).catch(() => {}); // show the shop's own name, now that it exists
    for (const id of ['loginForm', 'setupForm', 'authHero']) $(id).hidden = true;
    $('authTop').hidden = false; $('auth').classList.remove('setup');
    $('gate').hidden = false;
    $('gateOut').onclick = async (e) => { e.preventDefault(); try { await post('api/auth/logout', {}); } catch (err) { /* already out */ } location.reload(); };
    if (kind === 'enrol') {
      $('gateTitle').textContent = 'Set up two-factor sign-in';
      $('gateBody').innerHTML = '<p class="muted" style="margin-top:0">Your shop requires this for admins. It takes about two minutes.</p><div id="gateEnrol"></div>';
      TwoFA.enrol($('gateEnrol'), { onDone: afterSignIn });
    } else {
      $('gateTitle').textContent = 'Choose a new password';
      $('gateBody').innerHTML = `<p class="muted" style="margin-top:0">For your safety, choose a password of your own before you continue.</p><div id="gwMsg"></div>
        <label>Current password</label><input id="gwCur" type="password" autocomplete="current-password">
        <label>New password (at least 8 characters)</label><input id="gwNew" type="password" autocomplete="new-password">
        <button class="primary cta" id="gwGo" type="button">Save and continue</button>`;
      $('gwGo').onclick = async () => {
        try { await post('api/auth/password', { current: $('gwCur').value, next: $('gwNew').value }); await afterSignIn(); }
        catch (err) { msg($('gwMsg'), err.message); }
      };
    }
  }

  let state = { user: null, needs_setup: false };
  try {
    const [brand, me] = await Promise.all([fetch('api/brand').then((r) => r.json()), fetch('api/auth/me').then((r) => r.json())]);
    state = me;
    Theme.remember(brand);
    Theme.apply(me.needs_setup ? { ...brand, shop_name: '', tagline: '' } : brand); // before set-up the name is just a placeholder
  } catch (e) {
    $('loginForm').hidden = false; // the form carries the message
    return msg($('loginMsg'), 'Cannot reach the server. Check your connection and reload.');
  }
  if (state.user) return afterSignIn();

  // Before set-up there is no shop name yet, so Tillo's own logo leads; afterwards the shop's name and colours do.
  $('authHero').hidden = !state.needs_setup;
  $('authTop').hidden = state.needs_setup;
  $('auth').classList.toggle('setup', state.needs_setup);
  $('loginForm').hidden = state.needs_setup;
  $('setupForm').hidden = !state.needs_setup;

  $('loginForm').onsubmit = async (e) => {
    e.preventDefault();
    const body = { username: $('liUser').value, password: $('liPass').value };
    if (!$('liCodeWrap').hidden) body.code = $('liCode').value;
    try { await post('api/auth/login', body); $('liPass').value = ''; $('liCode').value = ''; await afterSignIn(); }
    catch (err) {
      if (err.code === 'code_required') { $('liCodeWrap').hidden = false; $('liCode').focus(); msg($('loginMsg'), 'Enter the 6-digit code from your authenticator app, or one of your recovery codes.'); }
      else msg($('loginMsg'), err.message);
    }
  };
  $('setupForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await post('api/auth/setup', { shop_name: $('suShop').value, name: $('suName').value, username: $('suUser').value, password: $('suPass').value, setup_code: $('suCode').value });
      $('suPass').value = '';
      await afterSignIn();
    } catch (err) { msg($('setupMsg'), err.message); }
  };
})();
