// Barcode scanners that work like a keyboard (the HC-710B in USB, 2.4 GHz and Bluetooth modes): they "type" the code very fast and then usually press Enter.
// A person types far slower. This tells the two apart by speed alone, so a scan works without tapping a box first, and never steals what someone is typing.
// The detector is a plain state machine fed with key presses and the time (a test feeds it pretend keys); the part that listens to the page is at the bottom.
(function (g) {
  const DEFAULTS = { minLen: 4, maxLen: 40, maxGap: 50, endPause: 80 }; // milliseconds between keys; how long a pause ends a code that has no Enter

  function createDetector(opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    let buf = [], last = 0, slow = false;
    const reset = () => { buf = []; slow = false; };
    const clean = (chars) => chars.join('').replace(/[\u0000-\u001f\u007f\s]/g, '');
    const result = (type, extra = {}) => ({ type, ...extra });
    return {
      // A key went down. `key` is KeyboardEvent.key; `t` is the time in ms. Returns what the page should do:
      //   { type: 'char', start }  a character that may be part of a scan (the page remembers the box's text before it, if the first)
      //   { type: 'scan', code, how, restore } a whole code was recognised (restore: put back the text a box had before the burst)
      //   { type: 'none' } nothing to do (an ordinary key)
      key(key, t) {
        if (key === 'Enter' || key === 'Tab') {
          const ok = buf.length >= o.minLen && !slow, code = clean(buf.map((b) => b));
          const had = buf.length; reset();
          return ok && code.length >= o.minLen ? result('scan', { code, how: key, restore: true, count: had }) : result('none');
        }
        if (key.length !== 1) return result('none');                 // Shift, arrows, F-keys...
        if (buf.length && t - last > o.maxGap) { buf = []; slow = false; } // too slow to be a scanner: start again from this key
        const start = buf.length === 0; buf.push(key); last = t;
        if (buf.length > o.maxLen) reset();
        return result('char', { start });
      },
      // Time passed with no key: a code with no Enter is finished after a short pause.
      idle(t) {
        if (buf.length >= o.minLen && t - last >= o.endPause) { const code = clean(buf), had = buf.length; reset(); return code.length >= o.minLen ? result('scan', { code, how: 'pause', restore: true, count: had }) : result('none'); }
        if (buf.length && t - last >= o.endPause) reset();
        return result('none');
      },
      pending: () => buf.length,
      reset,
    };
  }

  // The scanner test page: events are { key, t }. Says what the scanner sent and whether Tillo would take it as a scan.
  function analyze(events, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const keys = events.filter((e) => e.key.length === 1 || e.key === 'Enter' || e.key === 'Tab');
    const chars = keys.filter((e) => e.key.length === 1), last = keys.at(-1);
    const suffix = last?.key === 'Enter' ? 'Enter' : last?.key === 'Tab' ? 'Tab' : 'none';
    const gaps = []; for (let i = 1; i < chars.length; i++) gaps.push(Math.round(chars[i].t - chars[i - 1].t));
    const avg = gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : 0, max = gaps.length ? Math.max(...gaps) : 0;
    const text = chars.map((c) => c.key).join('');
    const fast = chars.length >= 2 && max <= o.maxGap, longEnough = text.length >= o.minLen;
    const recognized = fast && longEnough;
    let advice;
    if (!chars.length) advice = 'Nothing arrived. Check that the scanner is connected (USB, 2.4 GHz or Bluetooth) and switched on, and that this page is in front.';
    else if (!longEnough) advice = `Only ${text.length} character${text.length === 1 ? '' : 's'} arrived. Tillo needs at least ${o.minLen} to call it a scan.`;
    else if (!fast) advice = `The characters came ${max} ms apart at the slowest. A scanner sends them within ${o.maxGap} ms, so Tillo takes this for typing. If it was a scanner, set it to send the code at full speed, or tell us its model.`;
    else if (suffix === 'none') advice = 'Recognised as a scan. Your scanner sends no Enter after the code, so Tillo ends the code by waiting a moment. This works, but is a little slower: set a suffix (Enter) in the scanner\'s manual if you can.';
    else advice = `Recognised as a scan. The scanner ends the code with ${suffix}.`;
    return { text, count: chars.length, gaps, avg_gap: avg, max_gap: max, suffix, recognized, advice };
  }

  // ---------- the page ----------
  // Calls onScan(code) for every scan, wherever the person's focus is. If the first characters of a burst landed in a text box, the box gets its old text back.
  function listen(onScan, { isActive = () => true, opts = {} } = {}) {
    const d = createDetector(opts); let el = null, before = null, timer = null;
    const finish = (r) => {
      if (el && before !== null && 'value' in el) { el.value = before; el.dispatchEvent(new Event('input', { bubbles: true })); }
      el = null; before = null; onScan(r.code, r);
    };
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || !isActive()) return;
      const t = performance.now(); clearTimeout(timer);
      const r = d.key(e.key, t);
      if (r.type === 'char' && r.start) { const a = document.activeElement; el = a && /^(INPUT|TEXTAREA)$/.test(a.tagName) && a.type !== 'checkbox' ? a : null; before = el ? el.value : null; }
      if (r.type === 'char') timer = setTimeout(() => { const s = d.idle(performance.now() + 1000); if (s.type === 'scan') finish(s); else { el = null; before = null; } }, d.pending() ? (opts.endPause ?? DEFAULTS.endPause) + 10 : 100);
      if (r.type === 'scan') { e.preventDefault(); e.stopPropagation(); finish(r); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }
  g.TilloScanner = { createDetector, analyze, listen, DEFAULTS };
})(typeof window !== 'undefined' ? window : globalThis);
