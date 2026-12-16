// All money here is whole paise (integers). Never floats.

export const toPaise = (rupees) => Math.round(Number(rupees) * 100);

// Shelf price includes GST: split a gross amount into the taxable value and the tax inside it.
export function splitInclusive(grossPaise, ratePct) {
  const taxable = Math.round((grossPaise * 100) / (100 + ratePct));
  return { taxable, tax: grossPaise - taxable };
}

// Same-state sale: tax splits into CGST and SGST (odd paise goes to SGST). Other state: all IGST.
export function splitTax(tax, interstate) {
  if (interstate) return { cgst: 0, sgst: 0, igst: tax };
  const cgst = Math.floor(tax / 2);
  return { cgst, sgst: tax - cgst, igst: 0 };
}

// Share `total` paise across `weights` in proportion, with no paise lost or invented.
export function allocate(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.map(() => 0);
  const shares = weights.map((w) => Math.floor((total * w) / sum));
  let left = total - shares.reduce((a, b) => a + b, 0);
  for (let i = 0; left > 0; i = (i + 1) % shares.length, left--) shares[i]++;
  return shares;
}

// Indian financial year runs April to March, judged by the date in India.
export function financialYear(date = new Date()) {
  const ist = new Date(date.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const start = ist.getMonth() >= 3 ? ist.getFullYear() : ist.getFullYear() - 1;
  const yy = (n) => String(n % 100).padStart(2, '0');
  return `${yy(start)}-${yy(start + 1)}`;
}

// A moment as SQLite text (UTC). Reports shift it +5:30 to get the Indian date.
export const stamp = (date = new Date()) => date.toISOString().slice(0, 19).replace('T', ' ');

// Today's date in India as YYYY-MM-DD.
export const todayIST = (date = new Date()) => date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
