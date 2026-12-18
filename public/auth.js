// Decides what the first screen is: set-up (nobody exists yet), sign-in, or the app itself.
// app.js is only loaded after a successful sign-in, so a signed-out phone never runs the billing screens.
(async () => {
  const $ = (id) => document.getElementById(id);
  const msg = (el, text) => { el.innerHTML = text ? `<div class="msg">${text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])}</div>` : ''; };
  const post = async (path, body) => {
    const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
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

  let state = { user: null, needs_setup: false };
  try {
    const [brand, me] = await Promise.all([fetch('api/brand').then((r) => r.json()), fetch('api/auth/me').then((r) => r.json())]);
    state = me;
    Theme.remember(brand);
    Theme.apply(me.needs_setup ? { ...brand, shop_name: '', tagline: '' } : brand); // before set-up the name is just a placeholder
  } catch (e) {
    return msg($('loginMsg'), 'Cannot reach the server. Check your connection and reload.');
  }
  if (state.user) return start(state.user);

  // Before set-up there is no shop name yet, so Tillo's own logo leads; afterwards the shop's name and colours do.
  $('authHero').hidden = !state.needs_setup;
  $('authTop').hidden = state.needs_setup;
  $('auth').classList.toggle('setup', state.needs_setup);
  $('loginForm').hidden = state.needs_setup;
  $('setupForm').hidden = !state.needs_setup;

  $('loginForm').onsubmit = async (e) => {
    e.preventDefault();
    try { start((await post('api/auth/login', { username: $('liUser').value, password: $('liPass').value })).user); $('liPass').value = ''; }
    catch (err) { msg($('loginMsg'), err.message); }
  };
  $('setupForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await post('api/auth/setup', { shop_name: $('suShop').value, name: $('suName').value, username: $('suUser').value, password: $('suPass').value, setup_code: $('suCode').value });
      $('suPass').value = '';
      start(r.user);
    } catch (err) { msg($('setupMsg'), err.message); }
  };
})();
