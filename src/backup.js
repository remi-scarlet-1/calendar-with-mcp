// Daily consistent snapshot with VACUUM INTO; keeps the newest BACKUP_KEEP files.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { today } from './dates.js';

export function backupNow(store) {
  fs.mkdirSync(config.backupDir, { recursive: true });
  const file = path.join(config.backupDir, `life-${today()}.db`);
  if (fs.existsSync(file)) return null;
  store.db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
  const all = fs.readdirSync(config.backupDir).filter(f => /^life-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - config.backupKeep))) fs.unlinkSync(path.join(config.backupDir, old));
  return file;
}

export function startBackups(store) {
  if (config.dbFile === ':memory:') return;
  const tick = () => { try { const f = backupNow(store); if (f) console.log(`backup written: ${f}`); } catch (e) { console.error('backup failed:', e.message); } };
  tick();
  setInterval(tick, 60 * 60 * 1000).unref();
}
