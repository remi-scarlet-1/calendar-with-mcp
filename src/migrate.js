// Upgrades an older life.db in place, once, when the server starts. The new tables are built from db/schema.sql itself
// (so an upgraded database is identical to a fresh one) and the old rows copied over, all in one transaction: if
// anything does not add up, nothing changes and the server refuses to start. A copy of the old database is written to
// the backup folder first.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

// Per version: what a row copied from the version before needs besides its own columns.
//   columns: { table: { column: SQL over the old row (alias o) } };  repair(store): after the copy
const STEPS = {
  2: {
    columns: {
      // chains were ordered by date; that order becomes the steps' places
      schedules: { chain_pos: `CASE WHEN o.chain_id IS NOT NULL THEN (SELECT count(*) FROM old_schedules p WHERE p.chain_id = o.chain_id
        AND (p.at_date, coalesce(p.at_time, ''), p.item_id) <= (o.at_date, coalesce(o.at_time, ''), o.item_id)) END` },
    },
    // rules that only became strict in this version
    repair: store => store.db.exec(`INSERT INTO todos(item_id, position)
      SELECT id, (SELECT coalesce(max(position), 0) FROM todos) + row_number() OVER (ORDER BY id) FROM items i
       WHERE type = 'todo' AND NOT EXISTS (SELECT 1 FROM todos t WHERE t.item_id = i.id)`),
  },
};

export function migrate(store, from, to, schemaSql) {
  if (to - from !== 1 || !STEPS[to]) throw new Error(`life.db has schema version ${from}: no upgrade from it to ${to}`);
  const { db } = store, step = STEPS[to], q = s => `"${s}"`;
  const names = type => store.all("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY rowid", type).map(r => r.name);
  if (store.file !== ':memory:') {
    fs.mkdirSync(config.backupDir, { recursive: true });
    const file = path.join(config.backupDir, `before-schema-${to}.db`);
    fs.rmSync(file, { force: true });                 // left by an attempt that failed: this one is current
    db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
  }
  db.exec('PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON');   // renaming the old tables must not redirect references to them
  try {
    db.exec('BEGIN IMMEDIATE');
    for (const type of ['trigger', 'view', 'index']) for (const n of names(type)) db.exec(`DROP ${type} ${q(n)}`);
    const tables = names('table'), counters = store.all('SELECT name, seq FROM sqlite_sequence');
    for (const t of tables) db.exec(`ALTER TABLE ${q(t)} RENAME TO ${q('old_' + t)}`);
    db.exec(schemaSql.replace(/^PRAGMA .*$/gm, ''));
    // the copy is not a new write: no rules or log while it runs
    const triggers = store.all("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'");
    for (const { name } of triggers) db.exec(`DROP TRIGGER ${q(name)}`);
    const columns = t => store.all(`PRAGMA table_info(${q(t)})`).map(c => c.name);
    for (const t of tables) {
      const old = columns('old_' + t), extra = step.columns[t] ?? {};
      const cols = columns(t).filter(c => old.includes(c) || extra[c]);
      const lost = old.filter(c => !cols.includes(c));
      if (lost.length) throw new Error(`column ${t}.${lost[0]} would be lost`);
      db.exec(`INSERT INTO ${q(t)}(${cols.join(', ')}) SELECT ${cols.map(c => extra[c] ?? 'o.' + c).join(', ')} FROM ${q('old_' + t)} o`);
      const n = x => store.get(`SELECT count(*) AS n FROM ${q(x)}`).n;
      if (n(t) !== n('old_' + t)) throw new Error(`not every row of ${t} was copied`);
    }
    step.repair?.(store);
    for (const t of [...tables].reverse()) db.exec(`DROP TABLE ${q('old_' + t)}`);
    // ids and change numbers are never reused: keep the counters, also of tables that are empty now
    for (const { name, seq } of counters) if (tables.includes(name)) {
      db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(name);
      db.prepare('INSERT INTO sqlite_sequence(name, seq) VALUES (?, ?)').run(name, seq);
    }
    for (const { sql } of triggers) db.exec(sql);
    if (store.all('PRAGMA foreign_key_check').length) throw new Error('a reference points nowhere');
    store.checkRules();
    db.exec(`PRAGMA user_version = ${to}`);
    db.exec('COMMIT');
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw new Error(`upgrading life.db from schema version ${from} to ${to} failed, nothing was changed: ${e.message}`, { cause: e });
  } finally {
    db.exec('PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON');
  }
  console.log(`upgraded life.db from schema version ${from} to ${to}`);
}
