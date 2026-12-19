// A top bar for the app's own printable pages (invoice, credit note, job sheet, labels): a Back button and Print.
// Opened from inside the app, there is no browser back button (home-screen app), so this is the way back.
// A customer who opens an invoice link from WhatsApp must not see it: the app adds ?from=app to its own links, nothing else does.
(function () {
  const me = document.currentScript;
  const always = me && me.dataset.show === 'always';
  const fromApp = new URLSearchParams(location.search).get('from') === 'app';
  if (!always && !fromApp) return;
  const style = document.createElement('style');
  style.textContent = `.pagebar{position:sticky;top:0;z-index:50;display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--brand,#004441);color:var(--on-brand,#fff);padding:calc(6px + env(safe-area-inset-top)) 10px 6px;font:600 16px -apple-system,system-ui,sans-serif}
    .pagebar button{min-height:44px;min-width:44px;border:0;border-radius:12px;padding:0 16px;font:inherit;cursor:pointer;background:rgba(255,255,255,.16);color:inherit}
    .pagebar button.pb-print{background:var(--accent,#a0cd0f);color:var(--on-accent,#0e1f1d)}
    .pagebar .pb-title{flex:1;text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15px;opacity:.9}
    body.has-pagebar .printbtn{display:none}
    @media print{.pagebar{display:none}}`;
  document.head.appendChild(style);
  const bar = document.createElement('div');
  bar.className = 'pagebar';
  bar.innerHTML = '<button type="button" class="pb-back" aria-label="Back">‹ Back</button><span class="pb-title"></span><button type="button" class="pb-print">Print</button>';
  bar.querySelector('.pb-title').textContent = (me && me.dataset.title) || document.title;
  // Back is the browser's own history (the page before is the app, on the screen you were on). With no history, go to the app.
  bar.querySelector('.pb-back').onclick = () => { if (history.length > 1) history.back(); else location.href = './'; };
  bar.querySelector('.pb-print').onclick = () => print();
  const place = () => { document.body.insertBefore(bar, document.body.firstChild); document.body.classList.add('has-pagebar'); };
  if (document.body) place(); else document.addEventListener('DOMContentLoaded', place);
})();
