// The one owner of life.db. Every write goes through tx(actor, fn): one SAVE row (who, when), and the change-log
// triggers record every row it touches under that save.
import { DatabaseSync, constants as C } from 'node:sqlite';
import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { today } from './dates.js';
import { migrate } from './migrate.js';
export const SCHEMA_VERSION = 2;
const SCHEMA_FILE = new URL('../db/schema.sql', import.meta.url);

// Logged tables: how to name a row (row_key), which item it concerns, and its key columns (for reverts).
const LOGGED = {
  tags:          { keys: ['label'],                      item: null },
  contacts:      { keys: ['id'],                         item: null },
  glossary:      { keys: ['term'],                       item: null },
  items:         { keys: ['id'],                         item: 'id', leaves: ['id', 'title', 'type', 'draft'] },
  item_tags:     { keys: ['item_id', 'tag'],             item: 'item_id' },
  todos:         { keys: ['item_id'],                    item: 'item_id' },
  waits:         { keys: ['id'],                         item: 'item_id' },
  schedules:     { keys: ['item_id'],                    item: 'item_id' },
  recurrences:   { keys: ['item_id'],                    item: 'item_id' },
  alerts:        { keys: ['item_id', 'minutes_before'], item: 'item_id' },
  occurrences:   { keys: ['item_id', 'on_date'],         item: 'item_id' },
  chains:        { keys: ['id'],                         item: null },
};
export const AGENT_WRITABLE = new Set(Object.keys(LOGGED));
export const BULK_LIMIT = 20;
export const ACTORS = ['web', 'agent', 'system'];
const QUERY_SLOTS = 4;
let running = 0;   // agent queries running now

export class DbError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

export class Store {
  constructor(file) {
    this.file = file;
    this.actor = null;
    this.db = new DatabaseSync(file, { enableForeignKeyConstraints: true });
    this.saveId = null;
    this.db.function('app_actor', { deterministic: false }, () => this.actor);
    this.db.function('app_home_tz', { deterministic: true }, () => config.tz);   // schedules.tz default
    this.db.function('app_today', { deterministic: false }, () => today());                 // the home time zone's day, not UTC's
    this.db.function('app_tx', { deterministic: false }, () => this.saveId);
    if (file !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    try { this.init(); } catch (e) { this.db.close(); throw e; }
  }

  init() {
    const has = this.get("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'items'");
    if (!has) {
      this.db.exec(fs.readFileSync(SCHEMA_FILE, 'utf8'));
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    }
    const v = this.get('PRAGMA user_version').user_version;
    if (v < SCHEMA_VERSION) migrate(this, v, SCHEMA_VERSION, fs.readFileSync(SCHEMA_FILE, 'utf8'));
    else if (v > SCHEMA_VERSION) throw new Error(`life.db has schema version ${v}, this server only knows ${SCHEMA_VERSION}: it was written by a newer version of the app`);
    this.installLogTriggers();
  }

  // Generated from the live column lists, so they always match the schema.
  installLogTriggers() {
    const old = this.all("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'log\\_%' ESCAPE '\\'");
    for (const { name } of old) this.db.exec(`DROP TRIGGER "${name}"`);
    for (const [t, spec] of Object.entries(LOGGED)) {
      const cols = this.all(`PRAGMA table_info(${t})`).map(c => c.name);
      const obj = (R, keep = cols) => `json_object(${keep.map(c => `'${c}', ${R}.${c}`).join(', ')})`;
      const key = R => spec.keys.map(k => `CAST(${R}.${k} AS TEXT)`).join(" || '|' || ");
      // NULL once the item itself is gone (a rejected draft), so its own deletion can still be recorded
      const item = R => (spec.item ? `(SELECT id FROM items WHERE id = ${R}.${spec.item})` : 'NULL');
      const ins = (op, R, before, after) =>
        `INSERT INTO changes(save_id, tbl, row_key, item_id, op, before, after) VALUES (app_tx(), '${t}', ${key(R)}, ${item(R)}, '${op}', ${before}, ${after});`;
      // a deleted item leaves only its name behind: notes and the like are gone for good, with its history
      const gone = obj('OLD', spec.leaves);
      const changed = cols.map(c => `OLD.${c} IS NEW.${c}`).join(' AND ');
      this.db.exec(`
        CREATE TRIGGER log_${t}_ins AFTER INSERT ON ${t} BEGIN ${ins('insert', 'NEW', 'NULL', obj('NEW'))} END;
        CREATE TRIGGER log_${t}_upd AFTER UPDATE ON ${t} WHEN NOT (${changed}) BEGIN ${ins('update', 'NEW', obj('OLD'), obj('NEW'))} END;
        CREATE TRIGGER log_${t}_del AFTER DELETE ON ${t} BEGIN ${ins('delete', 'OLD', gone, 'NULL')} END;`);
    }
  }

  all(sql, ...p) { return this.db.prepare(sql).all(...p).map(plain); }
  get(sql, ...p) { const r = this.db.prepare(sql).get(...p); return r ? plain(r) : undefined; }
  run(sql, ...p) { return this.db.prepare(sql).run(...p); }
  // the newest change number ever given (never goes back, even when a rejected draft takes its history with it)
  maxSeq() { return this.get("SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name = 'changes'), 0) AS s").s; }

  // One write as one actor: one save. Any error rolls everything back; a save that changed nothing is not kept.
  // revert: the user takes changes back (shown as such in the history); final: not to be offered for Undo
  tx(actor, fn, { revert = false, final = false } = {}) {
    if (!ACTORS.includes(actor)) throw new Error(`unknown actor ${actor}`);
    if (this.actor) throw new Error('nested transaction');
    this.db.exec('BEGIN IMMEDIATE');
    this.actor = actor;
    try {
      this.saveId = Number(this.run('INSERT INTO saves(actor, is_revert) VALUES (?, ?)', actor, revert ? 1 : 0).lastInsertRowid);
      const r = fn();
      if (!this.get('SELECT 1 AS x FROM changes WHERE save_id = ?', this.saveId)) this.run('DELETE FROM saves WHERE id = ?', this.saveId);
      const bad = this.all('PRAGMA foreign_key_check');
      if (bad.length) throw new DbError(`foreign key violation: ${JSON.stringify(bad)}`);
      this.checkRules();
      this.db.exec('COMMIT');
      this.lastSave = this.saveId;
      // what the user can take back: their own write, unless it was itself taking something back or removed an item for good
      if (actor === 'web' && !revert && !final && this.get('SELECT 1 AS x FROM changes WHERE save_id = ?', this.saveId)
        && !this.get("SELECT 1 AS x FROM changes WHERE save_id = ? AND tbl = 'items' AND op = 'delete'", this.saveId)) this.undoable = this.saveId;
      return r;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw e;
    } finally {
      this.actor = null;
      this.saveId = null;
    }
  }

  // the rules about a finished write (schema view rule_violations)
  checkRules() {
    const v = this.get('SELECT v.item_id, v.problem, i.title FROM rule_violations v JOIN items i ON i.id = v.item_id LIMIT 1');
    if (v) throw new DbError(`#${v.item_id} ${v.title}: ${v.problem}`);
  }

  // ── Agent access ──

  // A single read-only statement in a child process on its own read-only connection, killed after timeoutMs, its
  // result capped at maxBytes. At most QUERY_SLOTS run at once (each is a process of its own).
  async readQueryIsolated(sql, limit = 500, timeoutMs = 3000, maxBytes = 1e6) {
    if (this.file === ':memory:') return this.readQuery(sql, limit);
    if (running >= QUERY_SLOTS) throw new DbError(`${QUERY_SLOTS} queries are already running: wait for one to finish`);
    running++;
    const child = fork(fileURLToPath(new URL('./query-worker.js', import.meta.url)), [], { execArgv: ['--max-old-space-size=128'], env: { ...process.env, WATCH_REPORT_DEPENDENCIES: '' }, serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    try {
      return await new Promise((resolve, reject) => {
        const t = setTimeout(() => { child.kill('SIGKILL'); reject(new DbError(`query took longer than ${timeoutMs / 1000} s and was stopped`)); }, timeoutMs);
        child.on('message', m => { if (!m || !('result' in m || 'error' in m)) return; clearTimeout(t); child.kill(); m.error ? reject(new DbError(m.error)) : resolve(m.result); });
        child.once('error', e => { clearTimeout(t); reject(new DbError(e.message)); });
        child.once('exit', code => { clearTimeout(t); reject(new DbError(`query process ended (${code})`)); }); // no-op if already settled
        child.send({ file: this.file, sql, limit, maxBytes });
      });
    } finally { running--; }
  }

  // A single read-only statement. Writes, PRAGMA, ATTACH and transactions are refused by the authorizer.
  readQuery(sql, limit = 500) {
    this.db.setAuthorizer(readOnlyAuthorizer);
    let stmt;
    try { stmt = this.db.prepare(oneStatement(sql)); } finally { this.db.setAuthorizer(null); }
    const out = [];
    for (const r of stmt.iterate()) { if (out.length >= limit) return { rows: out, truncated: true }; out.push(plain(r)); }
    return { rows: out, truncated: false };
  }

  // Raw SQL as an agent. NOT exposed over MCP (agents use typed tools); kept for tests and admin scripts.
  // More than BULK_LIMIT row changes needs bulk = true.
  agentWrite(sql, basedOnSeq, { bulk = false } = {}) {
    return this.agentTx(basedOnSeq, () => {
      this.db.setAuthorizer(agentWriteAuthorizer);
      try { this.db.exec(sql); } finally { this.db.setAuthorizer(null); }
      const n = this.get('SELECT count(*) AS n FROM changes WHERE save_id = ?', this.saveId).n;
      if (n > BULK_LIMIT && !bulk) throw new DbError(`this write would change ${n} rows (limit ${BULK_LIMIT}); nothing saved. If that is really intended, repeat it with bulk = true.`);
    });
  }

  // Any agent write (raw SQL or a typed tool), with the conflict guard. Returns the changes it made.
  agentTx(basedOnSeq, fn) {
    if (basedOnSeq > this.maxSeq()) throw new DbError(`based_on_seq ${basedOnSeq} was never given out (the newest is ${this.maxSeq()}); nothing saved. Pass the max_seq of the newest answer you have read.`);
    return this.tx('agent', () => {
      fn();
      const made = this.all('SELECT seq, tbl, row_key, item_id, op FROM changes WHERE save_id = ? ORDER BY seq', this.saveId);
      if (basedOnSeq != null) {
        const conflicts = this.conflictsSince(made, basedOnSeq);
        if (conflicts.length) throw new DbError('conflict: the user changed these rows after based_on_seq; nothing saved. Read their changes and retry with a newer based_on_seq.', { conflicts });
      }
      return made;
    });
  }

  conflictsSince(made, basedOnSeq) {
    if (!made.length) return [];
    const items = [...new Set(made.map(m => m.item_id).filter(Boolean))];
    const rows = made.map(m => `${m.tbl}|${m.row_key}`);
    return this.all(
      `SELECT seq, at, tbl, row_key, item_id, op, before, after FROM change_log
       WHERE actor = 'web' AND seq > ? AND save_id <> ?
         AND (item_id IN (SELECT value FROM json_each(?)) OR tbl || '|' || row_key IN (SELECT value FROM json_each(?)))
       ORDER BY seq`, basedOnSeq, this.saveId, JSON.stringify(items), JSON.stringify(rows)).map(parseChange)
      .filter(c => !(c.tbl === 'items' && c.op === 'update' && changedColumns(c).every(k => k === 'draft')));   // a draft accepted as it was: nothing to rethink
  }

  // ── Review (the user): every agent save is new to them until they accept it or undo it ──

  // Agent changes not accepted yet, each marked undone when it no longer has any effect (reverted, taken back by the
  // agent itself, or a rejected draft). A save whose changes are all undone needs no look.
  pendingReviews(itemId) { return this.pendingRaw(itemId).filter(c => c.live); }
  // all of them, live: their save still has some effect
  pendingRaw(itemId) {
    const rows = this.all(`SELECT * FROM pending_reviews ${itemId ? 'WHERE item_id = ?' : ''} ORDER BY seq`, ...(itemId ? [itemId] : [])).map(parseChange);
    const on = new Set(this.net(rows).flatMap(g => [...g.active.keys()]));
    for (const c of rows) c.undone = !on.has(c.seq);
    // the chain a new item started or joined comes with that item: nothing to judge on its own on the item it follows
    const makes = new Map(); for (const c of rows) if (c.tbl === 'items' && c.op === 'insert') makes.set(c.save_id, c.row_key);
    const all = itemId ? new Map(this.all("SELECT save_id, row_key FROM pending_reviews WHERE tbl = 'items' AND op = 'insert'").map(r => [r.save_id, r.row_key])) : makes;
    const comes = c => all.has(c.save_id) && (c.tbl === 'chains' || (c.tbl === 'schedules' && c.op === 'update' && all.get(c.save_id) !== c.row_key && changedColumns(c).every(k => k.startsWith('chain_'))));
    const live = new Set(rows.filter(c => !c.undone).map(c => c.save_id));
    return rows.filter(c => !comes(c)).map(c => ({ ...c, live: live.has(c.save_id) }));
  }

  // What agent changes (oldest first) amount to, row by row: [{ cs, live, active }], active: the changes that still have
  // an effect (seq -> their columns; ROW: that the row is there, or gone). A value changed several times in a row
  // (a -> b -> c) is one step from a to c; back to where it was (a -> b -> a), or changed by the user since, is none.
  net(changes) {
    const groups = new Map(), out = [];
    for (const c of changes) {
      if (!LOGGED[c.tbl]) continue;                // its table is gone: nothing left to look at or undo
      const key = img => `${c.tbl}|${LOGGED[c.tbl].keys.map(k => img[k]).join('|')}`;
      const g = groups.get(key(c.before ?? c.after)) ?? { cs: [], active: new Map() };
      if (!g.cs.length) out.push(g);
      g.cs.push(c); groups.set(key(c.after ?? c.before), g);        // a renamed tag is still the same row
    }
    const at = (img, k) => (k === ROW ? !!img : img?.[k] ?? null);
    for (const g of out) {
      g.live = this.liveRow(g.cs.at(-1)) ?? (g.cs[0].tbl === 'item_tags' ? g.cs.map(c => this.liveRow(c)).find(Boolean) : null) ?? null;   // (a tag that was called something else in between)
      for (const k of [ROW, ...new Set(g.cs.flatMap(c => Object.keys({ ...c.before, ...c.after })))]) {
        let run = [];
        for (const c of g.cs) {
          if (at(c.before, k) === at(c.after, k)) continue;
          if (run.length && at(run.at(-1).after, k) !== at(c.before, k)) run = [];     // the user changed it in between
          run.push(c);
        }
        if (!run.length || at(run[0].before, k) === at(run.at(-1).after, k) || at(g.live, k) !== at(run.at(-1).after, k)) continue;
        for (const c of run) g.active.set(c.seq, [...g.active.get(c.seq) ?? [], k]);
        (g.from ??= {})[k] = at(run[0].before, k);
      }
    }
    return out;
  }
  // The pending changes as the user has to judge them: one change per row they touched, from how it was to how it is now.
  // seqs: the logged changes behind it (what Revert takes), saves: their saves (what Accept takes).
  pendingNet(itemId) {
    const rows = this.pendingRaw(itemId), of = c => c.item_id ?? `${c.tbl}|${c.row_key}`, savesOf = new Map();   // accepting a thing takes every write on it, also one that undid another
    for (const c of rows) savesOf.set(of(c), (savesOf.get(of(c)) ?? new Set()).add(c.save_id));
    return this.net(rows).filter(g => g.active.size).map(({ cs, live, active, from }) => {
      const on = cs.filter(c => active.has(c.seq)), last = on.at(-1), base = { ...last, seqs: on.map(c => c.seq), writes: [...new Set(on.filter(c => !follows(c)).map(c => c.save_id))], saves: [...savesOf.get(of(last))] };
      if (!(ROW in from)) return { ...base, op: 'update', before: { ...live, ...from }, after: live };
      // (done or dropped by the user themselves: not the agent's)
      return live ? { ...base, op: 'insert', before: null, after: last.tbl === 'occurrences' && live.state !== last.after?.state ? { ...live, state: 'open' } : live } : { ...base, op: 'delete', before: on.find(c => c.before).before, after: null };
    }).sort((a, b) => a.seq - b.seq);
  }

  // Accept: these agent saves count as seen, each on its own (others stay pending). Drafts they created are accepted.
  // What they need comes along: the tag or contact an agent added for such an item, which is then in use.
  markReviewed(saveIds) {
    const ids = [...new Set([].concat(saveIds).map(Number))];
    for (const { id } of this.all(`WITH it AS (SELECT DISTINCT item_id FROM pending_reviews WHERE save_id IN (SELECT value FROM json_each(?)) AND tbl IN ('items', 'item_tags', 'waits')),
        who AS (SELECT contact_id AS id FROM waits WHERE item_id IN it UNION SELECT c.org_id FROM waits w JOIN contacts c ON c.id = w.contact_id WHERE w.item_id IN it)
      SELECT DISTINCT save_id AS id FROM pending_reviews WHERE op = 'insert'
        AND ((tbl = 'tags' AND row_key IN (SELECT tag FROM item_tags WHERE item_id IN it)) OR (tbl = 'contacts' AND CAST(row_key AS INTEGER) IN who))`, JSON.stringify(ids))) if (!ids.includes(id)) ids.push(id);
    for (const id of ids) {
      const s = this.get('SELECT actor FROM saves WHERE id = ?', id);
      if (!s) throw new DbError(`save ${id} does not exist`);
      if (s.actor !== 'agent') throw new DbError(`save ${id} was not made by an agent`);
    }
    return this.tx('web', () => {
      let n = 0;
      for (const id of ids) n += Number(this.run('INSERT OR IGNORE INTO reviewed(save_id) VALUES (?)', id).changes);
      this.run(`UPDATE items SET draft = 0 WHERE draft = 1 AND id IN (SELECT item_id FROM change_log
                WHERE actor = 'agent' AND tbl = 'items' AND op = 'insert' AND save_id IN (SELECT value FROM json_each(?)))`, JSON.stringify(ids));
      return n;
    }, { final: true });
  }
  // Accept from an item's details pane: the agent saves holding its pending changes (a save that also touched
  // another item is accepted whole; those items are returned so the app can say so)
  acceptItem(itemId) {
    itemId = Number(itemId);
    const saves = [...new Set(this.pendingRaw(itemId).map(c => c.save_id))];
    const also = saves.length ? this.all(`SELECT DISTINCT item_id FROM pending_reviews WHERE save_id IN (SELECT value FROM json_each(?))
                                          AND item_id IS NOT NULL AND item_id != ?`, JSON.stringify(saves), itemId).map(r => r.item_id) : [];
    if (saves.length) this.markReviewed(saves);
    if (this.get('SELECT draft FROM items WHERE id = ?', itemId)?.draft) this.tx('web', () => this.run('UPDATE items SET draft = 0 WHERE id = ?', itemId), { final: true });
    return { accepted_saves: saves.length, also_items: also };
  }

  // Undo agent changes, newest first. What the user changed themselves since then stays as they set it. Undoing the
  // creation of an item rejects the draft (deletes it with everything attached); drafts: items to reject whole.
  // What cannot go (a new tag that an accepted item carries) stays, and kept says why; if nothing can go, that is an error.
  // only: of changed rows just these fields (one line of Review)
  revert(seqs, drafts = [], only) {
    return this.tx('web', () => {
      const kept = new Set(); let n = 0;
      const attempt = (fn, id) => {
        this.db.exec('SAVEPOINT one');
        const loose = this.looseSteps();
        try { fn(); const s = this.looseSteps().find(x => x.id !== id && !loose.some(y => y.id === x.id)); if (s) throw new DbError(`#${s.id} ${s.title} has no date yet and follows this one: reject it too, or give it a date.`); n++; } catch (e) { this.db.exec('ROLLBACK TO one'); kept.add(plainError(e)); }
        this.db.exec('RELEASE one');
      };
      const want = new Set(seqs.map(Number));
      const cs = this.all(`SELECT * FROM change_log WHERE seq IN (SELECT value FROM json_each(?)) OR seq IN (SELECT seq FROM pending_reviews) ORDER BY seq`, JSON.stringify([...want])).map(parseChange);
      const other = cs.find(c => c.actor !== 'agent');
      if (other) throw new DbError(`change ${other.seq} was not made by an agent`);
      const on = new Set(this.net(cs).flatMap(g => [...g.active.keys()]));
      // drafts that follow one another go in whatever order works
      for (let left = drafts, last; left.length && left.length !== last;) {
        last = left.length; kept.clear();
        left = left.filter(id => { const was = n; attempt(() => this.rejectDraft(id)); return n === was; });
      }
      // a to-do an agent put on the Schedule, whose date the user set since: that date is not thrown away
      for (const c of cs) if (want.has(c.seq) && on.has(c.seq) && c.tbl === 'schedules' && c.op === 'insert' && !cs.some(x => x.tbl === 'items' && x.op === 'insert' && x.item_id === c.item_id)
        && this.get("SELECT 1 AS x FROM change_log WHERE actor = 'web' AND tbl = 'schedules' AND op = 'update' AND item_id = ? AND seq > ? AND NOT is_revert", c.item_id, c.seq)) {
        kept.add(`${this.nameOf(c)} stays on your Schedule: you set its date yourself since. Its details have “Make it a to-do”.`);
        for (const x of cs) if (x.item_id === c.item_id && (['schedules', 'todos'].includes(x.tbl) || (x.tbl === 'items' && x.before?.type !== x.after?.type))) want.delete(x.seq);
      }
      for (const c of cs.reverse()) {
        if (!want.has(c.seq) || !on.has(c.seq) || follows(c)) continue;
        if (!this.get('SELECT 1 AS x FROM changes WHERE seq = ?', c.seq)) continue;       // gone with a draft rejected a moment ago
        attempt(() => (c.tbl === 'items' && c.op === 'insert' ? this.rejectDraft(Number(c.row_key)) : this.restore(c, only)), c.item_id);
      }
      if (!n && kept.size) throw new DbError([...kept].join(' '));
      return { reverted: n, kept: [...kept] };
    }, { revert: true });
  }
  revertSave(saveId) {
    return this.revert(this.all('SELECT seq FROM change_log WHERE save_id = ? AND actor = ?', Number(saveId), 'agent').map(r => r.seq));
  }
  // Undo the user's own last action (one save, or the few it took), right after it: every value it set goes back and what
  // it created goes, all or none.
  undo(saveIds) {
    const ids = JSON.stringify([].concat(saveIds).map(Number)), no = () => { throw new DbError('This can no longer be undone'); };
    const cs = this.all("SELECT * FROM change_log WHERE save_id IN (SELECT value FROM json_each(?)) AND actor = 'web' ORDER BY seq DESC", ids).map(parseChange);
    if (!cs.length || cs.some(c => c.tbl === 'items' && c.op === 'delete')) no();
    const made = cs.filter(c => c.tbl === 'items' && c.op === 'insert').map(c => Number(c.row_key));
    const since = made.length ? this.all('SELECT * FROM change_log WHERE item_id IN (SELECT value FROM json_each(?)) AND save_id NOT IN (SELECT value FROM json_each(?)) ORDER BY seq', JSON.stringify(made), ids).map(parseChange) : [];
    if (this.net(since).some(g => g.active.size)) no();                // it was worked on since, and that was not undone
    const what = made.length || cs.at(-1).item_id == null ? null : this.nameOf(cs.at(-1));
    this.tx('web', () => {
      const before = [...this.looseSteps().map(x => x.id), ...cs.map(c => c.item_id)];   // (a step that stood first without a date before this may do so again)
      for (const id of made) this.removeItem(id);
      for (const c of cs) if (!follows(c) && !made.includes(c.item_id)) this.restore(c);
      if (this.looseSteps().some(x => !before.includes(x.id))) no();
    }, { revert: true });
    return what;
  }

  // undated steps that stand first in their chain (they should follow one with a date)
  looseSteps() {
    return this.all(`SELECT i.id, i.title FROM schedules s JOIN items i ON i.id = s.item_id WHERE s.at_date IS NULL
      AND NOT EXISTS (SELECT 1 FROM schedules p WHERE p.chain_id = s.chain_id AND (p.chain_pos < s.chain_pos OR (p.chain_pos = s.chain_pos AND p.item_id < s.item_id)))`);
  }

  liveRow(c) {
    if (!LOGGED[c.tbl]) return null;              // not a logged table
    const { keys } = LOGGED[c.tbl];
    const img = c.after ?? c.before;
    return this.get(`SELECT * FROM ${c.tbl} WHERE ${keys.map(k => `${k} IS ?`).join(' AND ')}`, ...keys.map(k => img[k]));
  }

  restore(c, only) {
    const { keys } = LOGGED[c.tbl];
    const img = c.after ?? c.before;
    const where = keys.map(k => `${k} IS ?`).join(' AND ');
    const kv = keys.map(k => img[k]);
    const live = this.liveRow(c);
    if (c.op === 'insert') {
      // one date of a series the agent moved, and the user ticked off since: only the move goes
      if (c.tbl === 'occurrences' && live && live.state !== c.after.state && live.state !== 'open') return this.run(`UPDATE occurrences SET moved_date = NULL, moved_time = NULL WHERE ${where}`, ...kv);
      try { this.run(`DELETE FROM ${c.tbl} WHERE ${where}`, ...kv); }
      catch (e) { if (/FOREIGN KEY/.test(e.message)) throw new DbError(this.inUse(c)); throw e; }
    }
    else if (c.op === 'update') {
      if (!live || changedColumns(c).every(k => same(live[k], c.before[k]))) return;       // gone, or back already
      this.fixOldChainImage(c, live);
      let cols = changedColumns(c).filter(k => same(live[k], c.after[k]) && (!only || only.includes(k)));
      if (only && !cols.length) return;
      // a chain and the place in it go together
      if (cols.includes('chain_id')) cols = [...new Set([...cols, 'chain_pos'])];
      else if (!same(c.before.chain_id, c.after.chain_id)) cols = cols.filter(k => k !== 'chain_pos');
      if (!cols.length) throw new DbError(`${this.nameOf(c)} was changed again later and stays as it is now.`);
      this.run(`UPDATE ${c.tbl} SET ${cols.map(k => `${k} = ?`).join(', ')} WHERE ${where}`, ...cols.map(k => c.before[k]), ...kv);
    } else {
      if (live) throw new DbError(`${this.nameOf(c)} was changed again later and stays as it is now.`);
      this.fixOldChainImage(c);
      const cols = Object.keys(c.before);
      this.run(`INSERT INTO ${c.tbl}(${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map(k => c.before[k]));
    }
  }

  nameOf(c) {
    const id = c.item_id ?? (c.after ?? c.before).item_id, it = id != null && this.get('SELECT title FROM items WHERE id = ?', id);
    return it ? `#${id} ${it.title}` : `“${(c.after ?? c.before).label ?? (c.after ?? c.before).name ?? c.row_key}”`;
  }
  // why a tag, contact or chain an agent added cannot go: what still uses it
  inUse(c) {
    const img = c.after, name = { tags: `The tag “${img.label}”`, contacts: `The contact “${img.name}”`, chains: 'The chain' }[c.tbl] ?? `This (${c.tbl} ${c.row_key})`;
    const by = this.all({ tags: 'SELECT id, title FROM items JOIN item_tags ON item_id = id WHERE tag = ?', contacts: 'SELECT DISTINCT i.id, i.title FROM items i JOIN waits w ON w.item_id = i.id WHERE w.contact_id = ?',
      chains: 'SELECT id, title FROM items JOIN schedules ON item_id = id WHERE chain_id = ?' }[c.tbl] ?? 'SELECT id, title FROM items WHERE id = ? AND 0', img[LOGGED[c.tbl].keys[0]]);
    return `${name} stays: ${by.length ? `${by.slice(0, 3).map(i => `#${i.id} ${i.title}`).join(', ')}${by.length > 3 ? ` and ${by.length - 3} more` : ''} still ${by.length > 1 ? 'use' : 'uses'} it.` : 'it is still in use.'}`;
  }

  // A schedule logged before schema version 2 has no place in its chain: keep the live one, or go to the end.
  fixOldChainImage({ tbl, before }, live) {
    if (tbl !== 'schedules' || 'chain_pos' in before) return;
    before.chain_pos = before.chain_id == null ? null
      : live?.chain_id === before.chain_id ? live.chain_pos
      : this.get('SELECT coalesce(max(chain_pos), 0) + 1 AS p FROM schedules WHERE chain_id = ?', before.chain_id).p;
  }

  // Reject an agent's draft: it goes with everything attached.
  rejectDraft(id) {
    id = Number(id);
    const it = this.get('SELECT draft, title FROM items WHERE id = ?', id);
    if (!it) return;
    if (!it.draft) throw new DbError(`item #${id} ${it.title} is no longer a draft (accepted)`);
    this.removeItem(id);
  }

  // Delete an item for good, whatever its state: the user only (web), and only naming the title they were shown.
  deleteItem(id, title) {
    id = Number(id);
    const it = this.get('SELECT title FROM items WHERE id = ?', id);
    if (!it) throw new DbError(`there is no item #${id}: it may be deleted already`);
    if (title !== it.title) throw new DbError(`#${id} is called “${it.title}” now: look at it again before deleting it`);
    this.removeItem(id);
  }

  // The item, everything attached and its history (changes.item_id cascades). Only "deleted #12 Title" stays in the log.
  removeItem(id) {
    for (const t of ['item_tags', 'waits', 'occurrences', 'recurrences', 'alerts', 'schedules', 'todos'])
      this.run(`DELETE FROM ${t} WHERE item_id = ?`, id);
    this.run('DELETE FROM items WHERE id = ?', id);
  }
}

// ── helpers ──
// the schema's own refusals (its last line of defence) in words
export function plainError(e) {
  if (e instanceof DbError) return e.message;
  const unique = /UNIQUE constraint failed: (\w+)\./.exec(e.message);
  if (unique) return { tags: 'There is already a tag with this name.', glossary: 'There is already a glossary term like this.', waits: 'It is waiting on someone again since: end that wait first.' }[unique[1]] ?? 'This exists already.';
  if (/(NOT NULL|CHECK) constraint failed/.test(e.message)) return `That value is not possible here (${e.message.replace(/^.*constraint failed: /, '')}).`;
  if (/recorded occurrences/.test(e.message)) return 'Some dates of this series were marked or moved on their own. Take those back first, or end the series and start a new one.';
  if (/FOREIGN KEY constraint/.test(e.message)) return 'Something it refers to does not exist, or is still in use.';
  return e.message;
}

function plain(r) { return Object.assign({}, r); }

export function parseChange(c) {
  return { ...c, before: c.before ? JSON.parse(c.before) : null, after: c.after ? JSON.parse(c.after) : null };
}

const ROW = '(row)';                                // not a column: whether the row is there at all
// a tag's new name was carried to its items and terms by the database: it goes back with the tag
const follows = c => c.op === 'update' && c.tbl === 'item_tags';
const same = (a, b) => (a ?? null) === (b ?? null);
const changedColumns = c => Object.keys(c.after).filter(k => k in c.before && !same(c.before[k], c.after[k]));

export function oneStatement(sql) {
  const s = String(sql).trim().replace(/;\s*$/, '');
  if (!s) throw new DbError('empty query');
  if (/;\s*\S/.test(s.replace(/'(?:[^']|'')*'/g, "''"))) throw new DbError('query takes a single SELECT statement');
  return s;
}

const SECRET_TABLES = new Set(['tokens', 'push_settings', 'push_devices', 'push_sent']);
// pragma table functions (pragma_database_list, pragma_compile_options, ...) tell about the server, not the data
const hidden = table => SECRET_TABLES.has(table) || /^pragma_/i.test(table ?? '');

export function readOnlyAuthorizer(code, a1) {
  if (code === C.SQLITE_READ && hidden(a1)) return C.SQLITE_DENY;
  return [C.SQLITE_READ, C.SQLITE_SELECT, C.SQLITE_FUNCTION, C.SQLITE_RECURSIVE].includes(code) ? C.SQLITE_OK : C.SQLITE_DENY;
}

function agentWriteAuthorizer(code, a1, a2, dbName, trigger) {
  if (code === C.SQLITE_READ && hidden(a1)) return C.SQLITE_DENY;
  if (trigger) return C.SQLITE_OK; // statements inside triggers/views are part of the schema's own rules
  if ([C.SQLITE_READ, C.SQLITE_SELECT, C.SQLITE_FUNCTION, C.SQLITE_RECURSIVE].includes(code)) return C.SQLITE_OK;
  if ([C.SQLITE_INSERT, C.SQLITE_UPDATE, C.SQLITE_DELETE].includes(code) && dbName === 'main' && AGENT_WRITABLE.has(a1)) return C.SQLITE_OK;
  return C.SQLITE_DENY;
}
