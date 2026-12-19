// Photos (and PDFs) of supplier bills, kept in the shop's own database so they are part of its history. Admin only, never public.
// Each file is checked for real, like the logo: the first bytes must be a JPEG, PNG, WebP or PDF; anything else (an SVG or a web page with a picture's name) is refused.
// Files are served back with a fixed type chosen from what was checked, never from what the sender said.
import { tx } from './dbcore.mjs';
import { Bad } from './billing.mjs';

export const MAX_FILES = 6;             // per supplier bill
export const MAX_FILE_BYTES = 1_500_000; // per file, after the phone has made it small (a Cloudflare row is 2 MB at most)
export const MAX_UPLOAD_BODY = 2_200_000; // one file as base64 inside JSON; only the upload route may be this big

const b64bytes = (s) => {
  if (typeof s !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4 !== 0) throw new Bad('That file could not be read. Choose a photo or a PDF.');
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const same = (b, at, expect) => expect.every((v, i) => b[at + i] === v);
export function sniff(b) {
  if (same(b, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (same(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (same(b, 0, [0x52, 0x49, 0x46, 0x46]) && same(b, 8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  if (same(b, 0, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  return null;
}
export const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

export function listFiles(db, purchaseId) {
  return db.prepare('select id, mime, size, name, created_at from purchase_files where purchase_id = ? order by id').all(purchaseId).map((r) => ({ ...r }));
}
export function addFile(db, purchaseId, body, user) {
  if (!db.prepare('select 1 from purchases where id = ?').get(purchaseId)) throw new Bad('Supplier bill not found');
  const bytes = b64bytes(body.data);
  if (bytes.length < 16) throw new Bad('That file is empty or too small.');
  if (bytes.length > MAX_FILE_BYTES) throw new Bad(`That file is too big (${(MAX_FILE_BYTES / 1e6).toFixed(1)} MB at most). Take the photo again, or choose a smaller one.`);
  const mime = sniff(bytes);
  if (!mime) throw new Bad('Only photos (JPEG, PNG, WebP) and PDF files can be kept.');
  return tx(db, () => {
    if (db.prepare('select count(*) as n from purchase_files where purchase_id = ?').get(purchaseId).n >= MAX_FILES) throw new Bad(`A supplier bill can have ${MAX_FILES} photos at most.`);
    const name = String(body.name ?? '').replace(/[^\w .()-]/g, '').slice(0, 60) || `bill.${EXT[mime]}`;
    const id = Number(db.prepare('insert into purchase_files (purchase_id, mime, bytes, size, name, created_by) values (?,?,?,?,?,?)').run(purchaseId, mime, bytes, bytes.length, name, user?.id ?? null).lastInsertRowid);
    return { id, mime, size: bytes.length, name };
  });
}
export function getFile(db, purchaseId, fileId) {
  const f = db.prepare('select id, mime, bytes, name from purchase_files where id = ? and purchase_id = ?').get(fileId, purchaseId);
  if (!f) throw new Bad('That photo was not found');
  return { type: f.mime, bytes: new Uint8Array(f.bytes), name: f.name };
}
export function removeFile(db, purchaseId, fileId) {
  const f = db.prepare('select name from purchase_files where id = ? and purchase_id = ?').get(fileId, purchaseId);
  if (!f) throw new Bad('That photo was not found');
  db.prepare('delete from purchase_files where id = ?').run(fileId);
  return { removed: true, name: f.name };
}
export const usage = (db) => db.prepare('select count(*) as files, coalesce(sum(size), 0) as bytes from purchase_files').get();
