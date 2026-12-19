// The list of things on a bill being made: what happens when an item is scanned, typed, repeated or removed.
// No page in here (a test runs it as it is), so the rules are the same on the phone and in the checks.
(function (g) {
  const label = (it) => [it.name, it.size, it.colour].filter(Boolean).join(' ');
  const rupees = (p) => '₹' + (p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });

  // cart: [{ item, qty }]. Returns { cart, kind, line, text }.
  //   kind 'added'  : a new line, or one more of a many-of-the-same item  ("Added: Cotton kurti M Blue ₹999 (×2)")
  //   kind 'sold'   : a one-of-a-kind piece that is already sold          (nothing is added)
  //   kind 'already': a one-of-a-kind piece that is already on this bill (nothing is added)
  function addItem(cart, item) {
    const at = cart.findIndex((l) => l.item.id === item.id);
    if (item.kind === 'piece') {
      if (item.qty < 1) return { cart, kind: 'sold', text: `${label(item)} is already sold` };
      if (at >= 0) return { cart, kind: 'already', text: `Already on this bill: ${label(item)}` };
    }
    const next = cart.map((l) => ({ ...l }));
    if (at >= 0) next[at].qty += 1; else next.push({ item, qty: 1 });
    const qty = next[at >= 0 ? at : next.length - 1].qty;
    return { cart: next, kind: 'added', line: qty, text: `Added: ${label(item)} ${rupees(item.price_paise)} (×${qty})`,
      warn: item.kind === 'variant' && qty > item.qty ? `Only ${item.qty} in stock` : '' };
  }
  // delta +1 / -1; a many-of-the-same item at 0 leaves the list; a one-of-a-kind piece cannot go above 1
  function changeQty(cart, index, delta) {
    const l = cart[index];
    if (!l) return cart;
    const qty = l.qty + delta;
    if (qty < 1) return cart.filter((_, i) => i !== index);
    if (l.item.kind === 'piece' && qty > 1) return cart;
    return cart.map((x, i) => (i === index ? { ...x, qty } : x));
  }
  const remove = (cart, index) => cart.filter((_, i) => i !== index);
  const units = (cart) => cart.reduce((a, l) => a + l.qty, 0);
  const subtotal = (cart) => cart.reduce((a, l) => a + l.item.price_paise * l.qty, 0);
  const summary = (cart) => { const n = units(cart); return `${n} ${n === 1 ? 'item' : 'items'}, ${rupees(subtotal(cart))}`; };

  // The camera sees the same label many times a second. A code counts once, and counts again only after it has been out of view for `gapMs`
  // (so two of the same shirt are two scans, but holding one label steady is one).
  function scanGate(gapMs = 900) {
    const seen = new Map();
    return (code, now = Date.now()) => { const last = seen.get(code); seen.set(code, now); return last === undefined || now - last > gapMs; };
  }
  g.TilloCart = { addItem, changeQty, remove, units, subtotal, summary, scanGate, label };
})(typeof window !== 'undefined' ? window : globalThis);
