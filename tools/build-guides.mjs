// Builds the shop guide and the feature sheet (English and Telugu) from tools/guide-content.mjs.
//   node tools/build-guides.mjs
// Writes public/guide.html, guide-te.html, features.html, features-te.html and guide-qr.svg. The generated files are committed;
// edit the content file, not the HTML.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SECTIONS, FEATURES, UI, LINK, URL } from './guide-content.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');
// A fingerprint of the content and this script, written into every page, so a test can tell when the pages are out of date.
export const sourceStamp = () => createHash('sha256').update(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'guide-content.mjs'))).update(readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 16);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// The QR code for the sign-in address, drawn once here so the pages need no script.
function qrSvg(text) {
  const ctx = {}; runInNewContext(readFileSync(join(pub, 'vendor/qrcode.js'), 'utf8'), ctx);
  const q = ctx.qrcode(0, 'M'); q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 8, margin: 0, scalable: true });
}
writeFileSync(join(pub, 'guide-qr.svg'), qrSvg(URL));

const head = (L, title, bodyClass) => `<!DOCTYPE html>
<html lang="${L.lang}">
<head>
<meta charset="utf-8">
<!-- built by tools/build-guides.mjs from tools/guide-content.mjs; source ${sourceStamp()}. Edit the content file, not this page. -->
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(L.cover)}">
<link rel="stylesheet" href="guide.css">
</head>
<body class="${bodyClass} lang-${L.lang}">`;

function block(b, L, code) {
  const t = (x) => x[code];
  switch (b.k) {
    case 'p': return `<p>${t(b)}</p>`;
    case 'h': return `<h3 class="sub">${t(b)}</h3>`;
    case 'list': return `<ul>${t(b).map((x) => `<li>${x}</li>`).join('')}</ul>`;
    case 'steps': {
      const ol = `<ol${b.start ? ` start="${b.start}"` : ''}>${t(b).map((x) => `<li>${x}</li>`).join('')}</ol>`;
      if (!b.shot) return `<div class="stepbox">${ol}</div>`;
      return `<div class="stepbox has-shot">${ol}<figure class="shot"><img src="guide-img/${b.shot}" alt="${esc(t(b.cap))}" width="230" height="497" loading="lazy"><figcaption>${esc(t(b.cap))}</figcaption></figure></div>`;
    }
    case 'tip': return `<div class="note tip"><strong class="tag">${L.tip}</strong><p>${t(b)}</p></div>`;
    case 'warn': return `<div class="note warn"><strong class="tag">${L.warn}</strong><p>${t(b)}</p></div>`;
    case 'table': return `<table class="grid"><thead><tr>${b.head[code].map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r[code].map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    case 'qa': return `<div class="qa"><h3>${t(b.q)}</h3><p>${t(b.a)}</p></div>`;
    default: throw new Error(`unknown block ${b.k}`);
  }
}

function guide(code) {
  const L = UI[code];
  const toc = SECTIONS.map((s) => `<li><a href="#${s.id}">${s.title[code]}</a></li>`).join('');
  const parts = SECTIONS.map((s, i) => `<section class="part" id="${s.id}"><h2><span class="num">${i + 1}</span><span>${s.title[code]}</span></h2>\n${s.blocks.map((b) => block(b, L, code)).join('\n')}\n</section>`).join('\n');
  return `${head(L, L.title, 'guide')}
<header class="cover"><div class="wrap">
  <div>
    <img class="brandlogo" src="brand/tillo-logo.png" alt="Tillo">
    <h1>${esc(L.title)}</h1>
    <p class="sub">${esc(L.cover)}</p>
    <p class="forwho">${esc(L.forWho)}</p>
    <a class="openline" href="${URL}">${LINK}</a>
    <p class="langnote">${L.note}</p>
    <div class="actions noprint"><a href="download/tillo-guide-${L.name}.pdf" download>${esc(L.download)}</a><button type="button" onclick="window.print()">${esc(L.print)}</button><a href="${L.otherHref}">${esc(L.other)}</a><a href="${L.featuresHref}">${esc(L.featuresLink)}</a><a href="${URL}">${esc(L.openApp)}</a></div>
  </div>
  <div class="qrbox"><img src="guide-qr.svg" alt="QR code for ${LINK}" width="150" height="150"><span>${esc(L.scan)}</span></div>
</div></header>
<nav class="toc"><div class="wrap"><h2>${esc(L.contents)}</h2><ol>${toc}</ol></div></nav>
<main class="wrap">
${parts}
</main>
<footer class="end"><div>Tillo · <a href="${URL}">${LINK}</a> · fawlabs.in</div><a class="top" href="#top" onclick="window.scrollTo(0,0);return false">${esc(L.backToTop)}</a></footer>
</body>
</html>
`;
}

function sheet(code) {
  const L = UI[code], F = FEATURES;
  const title = code === 'en' ? 'Tillo: what you get' : 'Tillo: మీకు ఏమి లభిస్తుంది';
  const cards = F.groups.map((g) => `<div class="card"><h2>${esc(g.title[code])}</h2><ul>${g.items[code].map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`).join('\n');
  return `${head(L, title, 'sheet')}
<div class="tools noprint"><a href="download/tillo-features-${L.name}.pdf" download>${esc(L.download)}</a><button type="button" onclick="window.print()">${esc(L.print)}</button><a href="${code === 'en' ? 'features-te' : 'features'}">${esc(L.other)}</a><a href="${L.otherHref}">${esc(L.guideLink)}</a></div>
<div class="sheetpage">
<div class="band"><div>
  <img class="brandlogo" src="brand/tillo-logo.png" alt="Tillo">
  <h1>${esc(F.headline[code])}</h1>
  <p>${esc(F.sub[code])}</p>
</div></div>
<div class="cards">
${cards}
</div>
<div class="strip">${F.strip[code].map((x) => `<span>${esc(x)}</span>`).join('')}</div>
<div class="foot">
  <img class="qr" src="guide-qr.svg" alt="QR code for ${LINK}" width="86" height="86">
  <div class="txt"><p class="big">${esc(F.open[code])}: ${LINK}</p><p>${esc(F.guide[code])}</p><p>${esc(F.powered[code])}</p></div>
</div>
</div>
</body>
</html>
`;
}

for (const [file, html] of [['guide.html', guide('en')], ['guide-te.html', guide('te')], ['features.html', sheet('en')], ['features-te.html', sheet('te')]]) {
  writeFileSync(join(pub, file), html);
  console.log(`wrote public/${file} (${Math.round(html.length / 1000)} KB)`);
}
// every picture the guide mentions must exist
for (const s of SECTIONS) for (const b of s.blocks) if (b.shot && !existsSync(join(pub, 'guide-img', b.shot))) throw new Error(`missing picture ${b.shot}`);
