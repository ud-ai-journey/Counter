// What WhatsApp, Telegram and similar apps show when an invoice or credit-note link is pasted: the shop's name, the document number
// and the shop's logo. Those apps do not run the page's scripts, so the server fills these tags in when the page is opened.
// Only what the link already shows to whoever holds it is used (the page loads the same data from the same public address).
// Pages for invoices and credit notes are also marked "do not index", so search engines never list them.

export const PREVIEW_PAGES = { 'invoice.html': 'invoice', 'creditnote.html': 'credit-note' }; // file -> kind (as in /api/<kind>/<token>)

const escAttr = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rupees = (paise) => '₹' + (Number(paise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const clip = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1).trimEnd() + '…' : String(s));

export const NOINDEX = '<meta name="robots" content="noindex, nofollow">';

// `data` is the document as the public API returns it (shop settings included). Returns the tags, or '' if there is nothing sensible to say.
export function previewTags(kind, data, { origin, base = '', token }) {
  const shop = String(data?.shop?.shop_name ?? '').trim();
  if (!data || !shop) return '';
  const url = `${origin}${base}/${kind === 'invoice' ? 'invoice' : 'creditnote'}?t=${encodeURIComponent(token)}`;
  let title, desc;
  if (kind === 'invoice') {
    const gone = data.status === 'cancelled';
    title = `${gone ? 'Cancelled invoice' : 'Invoice'} ${data.invoice_no} from ${shop}`;
    desc = gone ? 'This invoice was cancelled.'
      : `Total ${rupees(data.total_paise)}${data.due_paise > 0 ? `. Balance due ${rupees(data.due_paise)}` : ''}. Tap to see your GST invoice.`;
  } else {
    title = `Credit note ${data.cn_no} from ${shop}`;
    desc = `${rupees(data.total_paise)} credited. Tap to see your credit note.`;
  }
  title = clip(title, 90); desc = clip(desc, 160);
  const logo = data.shop.logo_v ? `${origin}${base}/api/logo?v=${encodeURIComponent(data.shop.logo_v)}` : '';
  // With a logo, the shop's own picture is shown (a small square preview). Without one, no picture: the shop's invoice is not an advert for anyone else.
  return [
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${escAttr(shop)}">`,
    `<meta property="og:title" content="${escAttr(title)}">`,
    `<meta property="og:description" content="${escAttr(desc)}">`,
    `<meta property="og:url" content="${escAttr(url)}">`,
    ...(logo ? [`<meta property="og:image" content="${escAttr(logo)}">`, `<meta property="og:image:alt" content="${escAttr(shop)}">`] : []),
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${escAttr(title)}">`,
    `<meta name="twitter:description" content="${escAttr(desc)}">`,
    ...(logo ? [`<meta name="twitter:image" content="${escAttr(logo)}">`] : []),
  ].join('\n');
}
