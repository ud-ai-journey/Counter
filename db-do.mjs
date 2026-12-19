// Makes a Durable Object's built-in SQLite look like the database the rest of the code expects
// (prepare(sql).run/get/all, exec, transaction), so none of the billing logic had to change.
export class DoDb {
  constructor(storage) {
    this.storage = storage;
    this.sql = storage.sql;
    this.rowsWritten = 0; // every row the app has written since this object woke up (index entries count too, as Cloudflare bills them)
  }

  exec(text) { this.sql.exec(text).toArray(); }

  prepare(text) {
    const sql = this.sql, db = this;
    // Cloudflare refuses `undefined` and booleans as values; Node's SQLite quietly accepts them.
    const bind = (args) => args.map((a) => (a === undefined ? null : typeof a === 'boolean' ? Number(a) : typeof a === 'bigint' ? Number(a) : a instanceof Uint8Array ? a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength) : a));
    return {
      run(...args) {
        const cur = sql.exec(text, ...bind(args)); cur.toArray(); db.rowsWritten += cur.rowsWritten ?? 0;
        const m = sql.exec('select changes() as changes, last_insert_rowid() as id').one();
        return { changes: m.changes, lastInsertRowid: m.id };
      },
      get(...args) {
        const next = sql.exec(text, ...bind(args)).next();
        return next.done ? undefined : next.value;
      },
      all(...args) { return sql.exec(text, ...bind(args)).toArray(); },
    };
  }

  // Cloudflare's own transaction: all or nothing, and nesting works (an inner failure undoes only the inner work).
  transaction(fn) { return this.storage.transactionSync(fn); }
}
