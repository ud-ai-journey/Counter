import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/scanner.js';
const S = globalThis.TilloScanner;
// feed a string as keys `gap` ms apart starting at t0; returns the last result and the time after
function type(d, text, gap, t0 = 0, suffix) {
  let t = t0, r;
  for (const ch of text) { r = d.key(ch, t); t += gap; }
  if (suffix) { r = d.key(suffix, t - gap + (suffix === 'Enter' ? gap : gap)); t += gap; }
  return { r, t };
}

test('a fast burst ending in Enter is a scan; a person typing the same digits is not', () => {
  const fast = S.createDetector(), a = type(fast, '10000001', 8, 1000, 'Enter');
  assert.deepEqual([a.r.type, a.r.code, a.r.how], ['scan', '10000001', 'Enter']);
  const slow = S.createDetector(), b = type(slow, '10000001', 120, 1000, 'Enter');
  assert.equal(b.r.type, 'none', 'typed by hand: left alone');
  const mid = S.createDetector(); assert.equal(type(mid, '10000001', 45, 0, 'Enter').r.type, 'scan', '45 ms between keys is still a scanner');
  const edge = S.createDetector(); assert.equal(type(edge, '10000001', 51, 0, 'Enter').r.type, 'none', '51 ms is a person');
});

test('one slow key in the middle spoils it; a code too short is not a scan; Tab ends a scan like Enter; no Enter works after a pause', () => {
  const d = S.createDetector(); d.key('1', 0); d.key('2', 10); d.key('3', 20); d.key('4', 200); d.key('5', 210);   // the third gap is slow: a new start at "4"
  assert.equal(d.key('Enter', 220).type, 'none', 'only "45" is in the buffer after the slow key: too short');
  const short = S.createDetector(); assert.equal(type(short, '123', 5, 0, 'Enter').r.type, 'none');
  const tab = S.createDetector(); const t = type(tab, 'AB-123', 6, 0, 'Tab'); assert.deepEqual([t.r.type, t.r.code, t.r.how], ['scan', 'AB-123', 'Tab']);
  const nonl = S.createDetector(), n = type(nonl, '4006381333931', 6, 0);
  assert.equal(nonl.idle(n.t + 30).type, 'none', 'not yet: the scanner might still be sending');
  const done = nonl.idle(n.t + 100); assert.deepEqual([done.type, done.code, done.how], ['scan', '4006381333931', 'pause']);
  assert.equal(nonl.idle(n.t + 300).type, 'none', 'and only once');
});

test('ordinary keys, shift and arrows never start a scan; whitespace and control characters are stripped; a buffer that runs on is dropped', () => {
  const d = S.createDetector(); assert.equal(d.key('Shift', 0).type, 'none'); assert.equal(d.key('ArrowLeft', 1).type, 'none'); assert.equal(d.pending(), 0);
  const sp = S.createDetector(); assert.equal(type(sp, 'AB 12 34', 5, 0, 'Enter').r.code, 'AB1234');
  const long = S.createDetector(); for (let i = 0; i < 60; i++) long.key('7', i * 5); assert.ok(long.pending() < 41);
  assert.equal(long.key('Enter', 400).type === 'scan' || long.pending() === 0, true);
  const two = S.createDetector(); const a = type(two, '11111111', 5, 0, 'Enter'), b = type(two, '22222222', 5, a.t + 500, 'Enter');
  assert.deepEqual([a.r.code, b.r.code], ['11111111', '22222222'], 'back-to-back scans');
});

test('the scanner test page: what arrived, how fast, what ended it, and advice in plain words', () => {
  const ev = (text, gap, suffix) => { const out = [...text].map((key, i) => ({ key, t: i * gap })); if (suffix) out.push({ key: suffix, t: text.length * gap }); return out; };
  const ok = S.analyze(ev('10000001', 8, 'Enter')); assert.deepEqual([ok.text, ok.suffix, ok.recognized, ok.avg_gap, ok.max_gap, ok.gaps.length], ['10000001', 'Enter', true, 8, 8, 7]); assert.match(ok.advice, /Recognised as a scan.*ends the code with Enter/);
  const none = S.analyze(ev('10000001', 8)); assert.equal(none.suffix, 'none'); assert.equal(none.recognized, true); assert.match(none.advice, /sends no Enter/);
  const tab = S.analyze(ev('10000001', 8, 'Tab')); assert.equal(tab.suffix, 'Tab');
  const slow = S.analyze(ev('10000001', 120, 'Enter')); assert.equal(slow.recognized, false); assert.match(slow.advice, /120 ms apart.*takes this for typing/);
  assert.match(S.analyze(ev('12', 5, 'Enter')).advice, /Only 2 characters arrived/);
  assert.match(S.analyze([]).advice, /Nothing arrived/);
  assert.equal(S.analyze([{ key: 'Shift', t: 0 }, ...ev('10000001', 8, 'Enter')]).text, '10000001', 'shift is ignored');
});
