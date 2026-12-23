// Child process: runs one read-only agent query on its own connection, so a slow query can be killed
// without stopping the server.
import { DatabaseSync } from 'node:sqlite';
import { oneStatement, readOnlyAuthorizer } from './db.js';

// about how much a row costs to send back; strings and blobs dominate
const size = row => Object.values(row).reduce((n, v) => n + (typeof v === 'string' ? v.length * 2 : v?.byteLength ?? 8), 0);

process.once('message', ({ file, sql, limit, maxBytes }) => {
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    db.function('app_actor', () => null);
    db.function('app_tx', () => null);
    db.function('app_today', () => null);
    db.setAuthorizer(readOnlyAuthorizer);
    const stmt = db.prepare(oneStatement(sql));
    db.setAuthorizer(null);
    const rows = []; let truncated = false, bytes = 0;
    for (const r of stmt.iterate()) {
      if (rows.length >= limit) { truncated = true; break; }
      bytes += size(r);
      if (bytes > maxBytes) throw new Error(`the result is larger than ${maxBytes / 1e6} MB: select fewer columns or rows, or use substr()`);
      rows.push({ ...r });
    }
    process.send({ result: { rows, truncated } }, () => process.exit(0));
  } catch (e) {
    process.send({ error: e.message }, () => process.exit(0));
  }
});
