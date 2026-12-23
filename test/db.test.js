import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/db.js';

function fresh() {
  const s = new Store(':memory:');
  s.tx('system', () => {
    s.run("INSERT INTO tags(label, position) VALUES ('Acme Corp', 1)");
    s.run("INSERT INTO items(id, title, summary, type) VALUES (1, 'Driving test', 'Exam', 'commitment')");
    s.run("INSERT INTO schedules(item_id, kind, at_date) VALUES (1, 'event', '2027-02-18')");
  });
  return s;
}

test('agent inserts become drafts and need a summary', () => {
  const s = fresh();
  assert.throws(() => s.agentWrite("INSERT INTO items(id, title, type) VALUES (2, 'X', 'todo')"), /summary/);
  s.agentWrite("INSERT INTO items(id, title, summary, type) VALUES (2, 'X', 'one line', 'todo'); INSERT INTO todos VALUES (2, 1)");
  assert.equal(s.get("SELECT draft FROM items WHERE id = 2").draft, 1);
  assert.throws(() => s.agentWrite("UPDATE items SET draft = 0 WHERE id = 2"), /only the user/);
});

test('agent cannot touch changes, tokens, schema or pragmas', () => {
  const s = fresh();
  for (const sql of ['DELETE FROM changes', 'DELETE FROM saves', 'INSERT INTO reviewed(save_id) VALUES (1)', "INSERT INTO tokens(name, sha256) VALUES ('a', '" + 'a'.repeat(64) + "')",
    'DROP TABLE glossary', 'PRAGMA foreign_keys = OFF', "ATTACH DATABASE 'x.db' AS x", 'BEGIN'])
    assert.throws(() => s.agentWrite(sql), /not authorized|authoriz/i, sql);
});

test('read-only query refuses writes and multiple statements', () => {
  const s = fresh();
  assert.equal(s.readQuery('SELECT count(*) AS n FROM items').rows[0].n, 1);
  assert.throws(() => s.readQuery("UPDATE items SET title = 'y'"));
  assert.throws(() => s.readQuery('SELECT 1; SELECT 2'), /single/);
});

test('conflict guard refuses agent writes on rows the user changed after based_on_seq', () => {
  const s = fresh();
  const seen = s.maxSeq();
  s.tx('web', () => s.run("UPDATE schedules SET at_date = '2027-02-19' WHERE item_id = 1"));
  assert.throws(() => s.agentWrite("UPDATE items SET notes = 'n' WHERE id = 1", seen), e => e.conflicts?.length === 1);
  s.agentWrite("UPDATE items SET notes = 'n' WHERE id = 1", s.maxSeq());
  assert.equal(s.get("SELECT notes FROM items WHERE id = 1").notes, 'n');
});

test('every write is logged with its actor; writes without the server fail', () => {
  const s = fresh();
  s.agentWrite("UPDATE items SET notes = 'hello' WHERE id = 1");
  const c = s.get("SELECT * FROM change_log WHERE tbl = 'items' AND op = 'update'");
  assert.equal(c.actor, 'agent');
  assert.equal(JSON.parse(c.after).notes, 'hello');
  assert.throws(() => s.run("UPDATE items SET notes = 'x'"), /NOT NULL/); // no actor set
});

test('revert restores the old version; reject removes a draft with its attachments', () => {
  const s = fresh();
  s.agentWrite("UPDATE schedules SET at_date = '2027-03-01' WHERE item_id = 1");
  s.agentWrite(`INSERT INTO items(id, title, summary, type) VALUES (3, 'D', 'draft one', 'todo');
                INSERT INTO item_tags VALUES (3, 'Acme Corp');
                INSERT INTO todos(item_id, position) VALUES (3, 1)`);
  const pend = s.pendingReviews();
  assert.equal(pend.length, 4);
  const move = pend.find(p => p.tbl === 'schedules');
  s.revert([move.seq]);
  assert.equal(s.get("SELECT at_date FROM schedules WHERE item_id = 1").at_date, '2027-02-18');
  const ins = pend.find(p => p.tbl === 'items' && p.op === 'insert');
  s.revert([ins.seq]);
  assert.equal(s.get("SELECT count(*) AS n FROM items WHERE id = 3").n, 0);
  assert.equal(s.pendingReviews().length, 0);
});

test('revert refuses when the row changed again later', () => {
  const s = fresh();
  s.agentWrite("UPDATE items SET notes = 'a' WHERE id = 1");
  s.agentWrite("UPDATE items SET notes = 'b' WHERE id = 1");
  const [first, second] = s.pendingReviews();
  assert.throws(() => s.revert([first.seq]), /undo that newer change/);
  s.revert([second.seq, first.seq]); // newest first works
  // what the user set since stays; the rest of the agent's change goes
  s.agentWrite("UPDATE items SET title = 'agent', notes = 'agent' WHERE id = 1");
  s.tx('web', () => s.run("UPDATE items SET notes = 'mine' WHERE id = 1"));
  s.revert(s.pendingReviews().map(c => c.seq));
  assert.equal(s.get('SELECT notes FROM items WHERE id = 1').notes, 'mine');
  assert.notEqual(s.get('SELECT title FROM items WHERE id = 1').title, 'agent');
  assert.ok(!s.pendingReviews().some(c => !c.undone));
  s.tx('web', () => s.run('UPDATE items SET notes = NULL WHERE id = 1'));
  assert.equal(s.get("SELECT notes FROM items WHERE id = 1").notes, null);
});

test('accepting is per save, in any order; it accepts the drafts in it and stays accepted', () => {
  const s = fresh();
  s.agentWrite("INSERT INTO items(id, title, summary, type) VALUES (2, 'X', 'one', 'todo'); INSERT INTO todos VALUES (2, 1)");
  s.agentWrite("UPDATE items SET notes = 'n' WHERE id = 1");
  const [first, second] = [...new Set(s.pendingReviews().map(p => p.save_id))];
  s.markReviewed(second);   // the later one first: the earlier stays pending
  assert.deepEqual([...new Set(s.pendingReviews().map(p => p.save_id))], [first]);
  assert.equal(s.get("SELECT draft FROM items WHERE id = 2").draft, 1);
  assert.deepEqual(s.acceptItem(2), { accepted_saves: 1, also_items: [] });
  assert.equal(s.get("SELECT draft FROM items WHERE id = 2").draft, 0);
  assert.equal(s.pendingReviews().length, 0);
  assert.throws(() => s.tx('web', () => s.run('DELETE FROM reviewed WHERE save_id = ?', first)), /stays accepted/);
  const web = s.tx('web', () => { s.run("UPDATE items SET notes = 'w' WHERE id = 1"); return s.saveId; });
  assert.throws(() => s.markReviewed(web), /not made by an agent/);
});

test('bulk writes over the limit need bulk = true', () => {
  const s = fresh();
  s.tx('system', () => { for (let i = 0; i < 25; i++) s.run('INSERT INTO todos VALUES (?, ?)', s.run("INSERT INTO items(title, summary, type) VALUES ('T', 's', 'todo')").lastInsertRowid, i); });
  assert.throws(() => s.agentWrite("UPDATE items SET notes = 'x'"), /limit 20/);
  assert.equal(s.agentWrite("UPDATE items SET notes = 'x'", undefined, { bulk: true }).length, 26);
});

test('all changes of one write share a save and can be reverted together', () => {
  const s = fresh();
  s.agentWrite("UPDATE items SET notes = 'a' WHERE id = 1; UPDATE schedules SET at_date = '2027-02-20' WHERE item_id = 1");
  const p = s.pendingReviews();
  assert.equal(new Set(p.map(c => c.save_id)).size, 1);
  s.revertSave(p[0].save_id);
  assert.equal(s.pendingReviews().length, 0);   // reverted = nothing left to look at
  assert.equal(s.get("SELECT at_date FROM schedules WHERE item_id = 1").at_date, '2027-02-18');
});

test('isolated query runs in a worker, refuses tokens and is stopped when too slow', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-'));
  const s = new Store(path.join(dir, 'life.db'));
  assert.equal((await s.readQueryIsolated('SELECT count(*) AS n FROM items')).rows[0].n, 0);
  await assert.rejects(s.readQueryIsolated('SELECT * FROM tokens'), /prohibited|not authorized/);
  await assert.rejects(s.readQueryIsolated('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c', 500, 500), /stopped/);
  s.db.close();
});

import { Domain } from '../src/domain.js';
import { createItem, updateItem, orderTodos, setWait, endWait, setOccurrence } from '../src/writes.js';
import { toZone } from '../src/dates.js';

test('times are shown in the home zone (UTC unless HOME_TZ is set) with the original zone as a hint', () => {
  assert.deepEqual(toZone('2027-01-14', '12:00', 'America/New_York'), { date: '2027-01-14', time: '17:00' });
  assert.deepEqual(toZone('2027-07-01', '22:00', 'America/New_York'), { date: '2027-07-02', time: '02:00' }); // summer time, next day
  const s = fresh(), d = new Domain(s);
  const id = s.tx('web', () => createItem(s, { title: 'Visa appointment', schedule: { kind: 'event', at_date: '2099-01-14', at_time: '12:00', tz: 'America/New_York' } }));
  const line = d.line(d.itemMap()[id]);
  assert.equal(line.when, '2099-01-14 17:00 (12:00 New York)');
  assert.equal(d.agenda({ from: '2099-01-01', to: '2099-02-01' }).items[0].time, '17:00');
  assert.throws(() => s.tx('web', () => createItem(s, { title: 'x', schedule: { kind: 'due', at_date: '2099-01-14', tz: 'Mars/Base' } })), /unknown time zone/);
});

test('type: dated = commitment, else todo; todos never get a date; an agent never turns a commitment into a todo', () => {
  const s = fresh(), d = new Domain(s);
  const a = s.tx('web', () => createItem(s, { title: 'share photos' }));
  const b = s.tx('web', () => createItem(s, { title: 'dated one', schedule: { kind: 'due', at_date: '2099-01-01' } }));
  const c = s.tx('web', () => createItem(s, { title: 'buy gift', type: 'todo', position: 1 }));
  assert.equal(s.get('SELECT type FROM items WHERE id = ?', a).type, 'todo');
  assert.equal(s.get('SELECT type FROM items WHERE id = ?', b).type, 'commitment');
  assert.deepEqual(d.todos().todos.map(t => t.id), [c, a]);              // position 1 pushed the other down
  assert.equal(d.todos().todos[1].when, null);
  assert.throws(() => s.tx('web', () => updateItem(s, a, { schedule: { kind: 'due', at_date: '2099-01-01' } })), /no date/);
  assert.throws(() => s.tx('web', () => s.run("INSERT INTO schedules(item_id, kind, at_date) VALUES (?, 'due', '2099-01-01')", a)), /no date/);
  assert.throws(() => s.tx('web', () => s.run("UPDATE items SET type = 'commitment' WHERE id = ?", a)), /always has a date/);
  assert.throws(() => s.agentTx(s.maxSeq(), () => updateItem(s, b, { type: 'todo' })), /cannot become a to-do/);   // only the user can turn it back
  assert.ok(!d.agenda({ from: '2099-01-01', to: '2099-02-01' }).items.some(i => i.id === a));
  s.tx('web', () => orderTodos(s, [a]));
  assert.deepEqual(d.todos().todos.map(t => t.id), [a, c]);
});

test('a wait needs who and when to follow up; closing ends it; window needs an end date', () => {
  const s = fresh(), d = new Domain(s);
  const a = s.tx('web', () => createItem(s, { title: 'loose one' }));
  const b = s.tx('web', () => createItem(s, { title: 'dated one', schedule: { kind: 'due', at_date: '2099-01-01' } }));
  assert.throws(() => s.tx('web', () => updateItem(s, a, { state: 'waiting' })), /not a state/);
  const org = Number(s.tx('web', () => s.run("INSERT INTO contacts(kind, name) VALUES ('org', 'City office')").lastInsertRowid));
  assert.throws(() => s.tx('web', () => setWait(s, a, { follow_up_on: '2099-01-01' })), /someone/);
  assert.throws(() => s.tx('web', () => setWait(s, a, { contact_id: org })), /follow up/);
  s.tx('web', () => setWait(s, a, { contact_id: org, follow_up_on: '2099-01-01', note: 'receipt' }));
  assert.throws(() => s.tx('web', () => s.run('INSERT INTO waits(item_id, contact_id, follow_up_on) VALUES (?, ?, ?)', a, org, '2099-01-02')), /UNIQUE/);
  const l = d.line(d.itemMap()[a]);
  assert.equal(l.waiting.on.name, 'City office'); assert.equal(l.waiting.follow_up_on, '2099-01-01');
  assert.equal(d.overview().waiting_on_others[0].id, a);
  s.tx('web', () => updateItem(s, a, { state: 'done' }));
  assert.ok(s.get('SELECT ended_on FROM waits WHERE item_id = ?', a).ended_on);
  assert.equal(d.itemMap()[a].wait_id, null);
  assert.throws(() => s.tx('web', () => setWait(s, a, { contact_id: org, follow_up_on: '2099-01-01' })), /only an open item/);
  s.tx('web', () => setWait(s, b, { contact_id: org, follow_up_on: '2099-01-01' }));
  s.tx('web', () => endWait(s, b));
  assert.equal(d.getItem(b).past_waits.length, 1);
  assert.throws(() => s.tx('web', () => updateItem(s, b, { schedule: { kind: 'event', at_date: '2099-01-01', certainty: 'window' } })), /range it falls in/);
});

test('item ids are numbers and every reference carries the title', () => {
  const s = fresh(), d = new Domain(s);
  const n = d.search('drving test').hits[0];
  assert.equal(n.id, 1); assert.equal(n.title, 'Driving test');
  s.agentWrite("UPDATE items SET notes = 'x' WHERE id = 1");
  assert.equal(d.changes({ since_seq: 0, actor: 'agent' }).changes[0].item, '#1 Driving test');
});

test('one state vocabulary; missed is derived, outcome is gone', () => {
  const s = fresh(), d = new Domain(s);
  assert.throws(() => s.tx('web', () => s.run("UPDATE items SET state = 'missed' WHERE id = 1")), /CHECK/);
  assert.throws(() => s.tx('web', () => s.run("UPDATE schedules SET outcome = 'passed' WHERE item_id = 1")), /outcome/);
  const p = s.tx('web', () => createItem(s, { title: 'old deadline', schedule: { kind: 'due', at_date: '2000-01-05' } }));
  const row = d.agenda({ from: '2000-01-01', to: '2000-01-31' }).items.find(i => i.id === p);
  assert.equal(row.state, 'open'); assert.equal(row.missed, true);
  s.tx('web', () => updateItem(s, p, { state: 'done' }));
  assert.equal(d.agenda({ from: '2000-01-01', to: '2000-01-31', include_closed: true }).items.find(i => i.id === p).missed, undefined);
});

test('when an item was closed comes from the change log', () => {
  const s = fresh(), d = new Domain(s);
  const a = s.tx('web', () => createItem(s, { title: 'x' }));
  assert.equal(d.itemMap()[a].closed_at, null);
  s.tx('web', () => updateItem(s, a, { state: 'done' }));
  const at = d.itemMap()[a].closed_at; assert.ok(at);
  s.tx('web', () => updateItem(s, a, { notes: 'later edit' }));
  assert.equal(d.itemMap()[a].closed_at, at);
  s.tx('web', () => updateItem(s, a, { state: 'open' }));
  assert.equal(d.itemMap()[a].closed_at, null);
});

test('contacts are who you wait on; org_id only on a person, pointing to an org', () => {
  const s = fresh(), d = new Domain(s);
  const org = Number(s.tx('web', () => s.run("INSERT INTO contacts(kind, name) VALUES ('org', 'Acme Corp')").lastInsertRowid));
  const p = Number(s.tx('web', () => s.run("INSERT INTO contacts(kind, name, org_id) VALUES ('person', 'Jan', ?)", org).lastInsertRowid));
  assert.throws(() => s.tx('web', () => s.run("INSERT INTO contacts(kind, name, org_id) VALUES ('org', 'Faculty', ?)", org)), /CHECK/);
  assert.throws(() => s.tx('web', () => s.run("INSERT INTO contacts(kind, name, org_id) VALUES ('person', 'Ann', ?)", p)), /organisation/);
  assert.throws(() => s.tx('web', () => s.run("UPDATE contacts SET kind = 'person' WHERE id = ?", org)), /cannot become a person/);
  assert.equal(s.get("SELECT count(*) AS n FROM sqlite_master WHERE name = 'item_contacts'").n, 0);
  assert.ok(!s.all('PRAGMA table_info(contacts)').some(c => ['reach', 'notes'].includes(c.name)));
  assert.ok(!s.all('PRAGMA table_info(occurrences)').some(c => c.name === 'note'));
  const it = s.tx('web', () => createItem(s, { title: 'tax', schedule: { kind: 'due', at_date: '2099-01-01' } }));
  s.tx('web', () => setWait(s, it, { contact_id: p, follow_up_on: '2099-01-01' }));
  const c = d.getContact(p);
  assert.equal(c.org.name, 'Acme Corp'); assert.equal(c.waiting_on_them[0].id, it);
  const ser = s.tx('web', () => createItem(s, { title: 'weekly', schedule: { kind: 'due', at_date: '2099-01-05' }, recurrence: { unit: 'week' } }));
  s.tx('web', () => setOccurrence(s, ser, '2099-01-12', { state: 'done' }));
  assert.equal(d.agenda({ from: '2099-01-01', to: '2099-01-31', include_closed: true }).items.find(i => i.id === ser && i.series_date === '2099-01-12').occurrence, 'done');
  assert.equal(d.getItem(ser).recurrence.recorded_occurrences[0].state, 'done');
});

test('a commitment always has a date: refused without one, the date cannot be removed, a rejected draft still goes', () => {
  const s = fresh();
  assert.throws(() => s.tx('web', () => createItem(s, { type: 'commitment', title: 'No date' })), /always has a date/);
  assert.throws(() => s.tx('web', () => updateItem(s, 1, { schedule: null })), /always has a date/);
  assert.throws(() => s.tx('system', () => s.run('DELETE FROM schedules WHERE item_id = 1')), /always has a date/);
  const id = s.tx('web', () => createItem(s, { type: 'commitment', title: 'Draft', schedule: { kind: 'due', at_date: '2027-01-05' } }));
  s.tx('web', () => { s.run('UPDATE items SET draft = 1 WHERE id = ?', id); s.run('DELETE FROM items WHERE id = ?', id); });
  assert.equal(s.get('SELECT count(*) AS n FROM schedules WHERE item_id = ?', id).n, 0);
});

test('tags are their label (case-insensitive, renames carry through), order is kept by the server', async () => {
  const { saveTag, orderTags, setTags } = await import('../src/writes.js');
  const s = fresh(), d = new Domain(s);
  s.tx('web', () => { saveTag(s, { label: 'Tax' }); saveTag(s, { label: 'Work' }); });
  assert.deepEqual(s.all('SELECT label, position FROM tags ORDER BY position').map(t => t.label + t.position), ['Acme Corp1', 'Tax2', 'Work3']);
  assert.throws(() => s.tx('web', () => saveTag(s, { label: 'tax', original: 'Work' })), /already a tag/);
  assert.throws(() => s.tx('web', () => saveTag(s, { label: 'TAX' })), /already a tag/);   // a new one never takes over an old one
  s.tx('web', () => setTags(s, 1, ['tax', 'acme corp'.toUpperCase()]));
  assert.deepEqual(s.all('SELECT tag FROM item_tags WHERE item_id = 1 ORDER BY tag').map(r => r.tag), ['Acme Corp', 'Tax']);
  s.tx('web', () => saveTag(s, { label: 'TAX', original: 'Tax' }));                       // only its spelling: the items follow
  assert.ok(s.get("SELECT 1 AS x FROM item_tags WHERE tag = 'TAX' COLLATE BINARY"));
  s.tx('web', () => saveTag(s, { label: 'Tax', original: 'TAX' }));
  assert.throws(() => s.tx('web', () => setTags(s, 1, ['nope'])), /no tag "nope"/);
  s.tx('web', () => { s.run("INSERT INTO glossary(term, meaning, tag) VALUES ('VAT', 'Value added tax', 'Tax')"); saveTag(s, { label: 'Taxes', original: 'Tax' }); });
  assert.ok(d.itemMap()[1].tags.includes('Taxes'));
  assert.equal(s.get("SELECT tag FROM glossary WHERE term = 'VAT'").tag, 'Taxes');
  s.tx('web', () => orderTags(s, ['Work']));
  assert.deepEqual(s.all('SELECT label FROM tags ORDER BY position').map(t => t.label), ['Work', 'Acme Corp', 'Taxes']);
  assert.deepEqual(s.all('SELECT position FROM tags ORDER BY position').map(t => t.position), [1, 2, 3]);
  assert.equal(d.agenda({ from: '2027-01-01', to: '2027-12-31', tags: ['taxes'] }).items[0].id, 1);
});

test('no item log, history: saves, cascade with a rejected draft, seq never goes back', () => {
  const s = fresh();
  assert.equal(s.get("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('item_log', 'change_reviews')").n, 0);
  s.tx('web', () => { s.run("INSERT INTO items(id, title, type) VALUES (2, 'T', 'todo')"); s.run('INSERT INTO todos VALUES (2, 1)'); });
  const before = s.maxSeq();
  s.tx('web', () => s.run("UPDATE items SET notes = notes WHERE id = 1"));          // no change: no save kept
  assert.equal(s.get('SELECT count(*) AS n FROM saves s WHERE NOT EXISTS (SELECT 1 FROM changes c WHERE c.save_id = s.id)').n, 0);
  s.agentWrite("INSERT INTO items(id, title, summary, type) VALUES (3, 'D', 'draft', 'todo'); INSERT INTO todos(item_id, position) VALUES (3, 1)");
  const top = s.maxSeq();
  assert.ok(top > before);
  s.revert(s.pendingReviews().map(c => c.seq));
  assert.equal(s.get('SELECT count(*) AS n FROM changes WHERE item_id = 3').n, 0);   // its history went with it
  assert.ok(s.maxSeq() >= top);                                                     // numbers are never reused
  assert.equal(s.pendingReviews().length, 0);
  assert.throws(() => s.tx('web', () => s.run('DELETE FROM changes WHERE item_id = 1')), /append-only/);
});

test('chains are commitments in date order; a chain of one goes away; to-dos cannot join', async () => {
  const { setChain, renameChain } = await import('../src/writes.js');
  const s = fresh(), d = new Domain(s);
  s.tx('web', () => {
    s.run("INSERT INTO items(id, title, summary, type) VALUES (2, 'Result', 'r', 'commitment'), (3, 'Interview', 'i', 'commitment'), (4, 'T', 't', 'todo')");
    s.run('INSERT INTO todos VALUES (4, 1)');
    s.run("INSERT INTO schedules(item_id, kind, at_date) VALUES (2, 'result', '2027-03-01'), (3, 'event', '2027-03-10')");
  });
  const c = s.tx('web', () => setChain(s, 2, { with_id: 1 }));          // a new chain of the two
  s.tx('web', () => setChain(s, 3, { with_id: 2 }));                     // joins it
  assert.deepEqual(d.chain(c).steps.map(x => x.id), [1, 2, 3]);           // by date
  assert.equal(d.getItem(3).chain.id, c);
  assert.throws(() => s.tx('web', () => setChain(s, 4, { with_id: 1 })), /to-do/);
  s.tx('web', () => renameChain(s, c, '  Licence  '));
  assert.equal(d.chain(c).name, 'Licence');
  s.tx('web', () => setChain(s, 3, { leave: true }));
  s.tx('web', () => setChain(s, 2, { leave: true }));                    // one step left: the chain goes
  assert.equal(s.get('SELECT count(*) AS n FROM chains').n, 0);
  assert.equal(s.get('SELECT count(*) AS n FROM schedules WHERE chain_id IS NOT NULL').n, 0);
  // an agent's chaining can be reverted as one save, chain and all
  s.agentWrite('INSERT INTO chains(id) VALUES (9); UPDATE schedules SET chain_id = 9, chain_pos = item_id WHERE item_id IN (1, 2)');
  s.revertSave(s.pendingReviews()[0].save_id);
  assert.equal(s.get('SELECT count(*) AS n FROM chains').n, 0);
  assert.equal(s.pendingReviews().length, 0);
});

async function call(api, method, path, body) {
  const res = { writeHead(code) { this.code = code; }, end(s) { this.body = JSON.parse(s); } };
  await api({ method }, res, new URL(path, 'http://x'), body);
  return res;
}

test('history pages back newest first; reference rows report their key and refuse a delete while in use', async () => {
  const { apiRoutes } = await import('../src/api.js');
  const s = fresh(), d = new Domain(s), api = apiRoutes(s, d);
  for (const t of ['a', 'b', 'c']) s.tx('web', () => s.run('UPDATE items SET notes = ? WHERE id = 1', t));
  const all = d.changes({}).changes.map(c => c.seq), top = all.at(-1);
  const page = await call(api, 'GET', `/api/changes?before=${top}&limit=2`);
  assert.deepEqual(page.body.changes.map(c => c.seq), [top - 1, top - 2]);   // older than top, newest first
  assert.equal(page.body.truncated, true);

  const org = await call(api, 'POST', '/api/ref/contacts', { kind: 'org', name: 'City University' });
  assert.equal(typeof org.body.key, 'number');
  const ann = await call(api, 'POST', '/api/ref/contacts', { kind: 'person', name: 'Ann', org_id: org.body.key });
  s.tx('web', () => setWait(s, 1, { contact_id: ann.body.key, follow_up_on: '2027-01-10' }));
  const c = await call(api, 'GET', `/api/contacts/${org.body.key}`);
  assert.deepEqual(c.body.members.map(m => m.name), ['Ann']);
  const del = await call(api, 'POST', '/api/ref/contacts', { original: ann.body.key, delete: true });
  assert.equal(del.code, 400); assert.match(del.body.error, /still in use/);
  const tag = await call(api, 'POST', '/api/ref/tags', { label: 'Tax ', original: '' });
  assert.equal(tag.body.key, 'Tax');
  assert.equal((await call(api, 'POST', '/api/ref/tags', { original: 'Acme Corp', delete: true })).body.error, undefined);   // not used: goes
});

test('Settings creates a token once, lists it without the secret, and revokes it', async () => {
  const { apiRoutes } = await import('../src/api.js');
  const { hashToken } = await import('../src/tokens.js');
  const s = fresh(), api = apiRoutes(s, new Domain(s));
  const made = await call(api, 'POST', '/api/tokens', { name: 'Claude Code' });
  assert.equal(made.code, 200);
  assert.match(made.body.token, /^[\w-]{43}$/);   // 32 random bytes
  assert.equal(s.get('SELECT sha256 FROM tokens WHERE id = ?', made.body.id).sha256, hashToken(made.body.token));
  assert.equal((await call(api, 'POST', '/api/tokens', { name: 'Claude Code' })).code, 400);   // names are unique
  assert.equal((await call(api, 'POST', '/api/tokens', { name: ' ' })).code, 400);
  const list = await call(api, 'GET', '/api/tokens');
  assert.deepEqual(Object.keys(list.body.tokens[0]).sort(), ['created_at', 'id', 'last_used_at', 'name', 'revoked_at']);   // never the hash or token
  assert.equal((await call(api, 'POST', `/api/tokens/${made.body.id}/revoke`, {})).code, 200);
  assert.ok(s.get('SELECT revoked_at FROM tokens WHERE id = ?', made.body.id).revoked_at);
  assert.equal((await call(api, 'POST', `/api/tokens/${made.body.id}/revoke`, {})).code, 400);   // already revoked
});

test('a token check notes when it was last used, and refuses revoked or unknown tokens', async () => {
  const { createToken, checkToken, revokeToken, listTokens } = await import('../src/tokens.js');
  const s = fresh(), { id, token } = createToken(s, 'agent');
  assert.equal(listTokens(s)[0].last_used_at, null);
  assert.equal(checkToken(s, token), id);
  assert.ok(listTokens(s)[0].last_used_at);
  assert.equal(checkToken(s, 'nope'), null);
  revokeToken(s, { id });
  assert.equal(checkToken(s, token), null);
});

test('review shows what agent changes amount to; there and back again is nothing, and what cannot go says why', () => {
  const s = fresh(), note = v => s.agentWrite(`UPDATE items SET notes = '${v}' WHERE id = 1`);
  s.tx('web', () => s.run("UPDATE items SET notes = 'A' WHERE id = 1"));
  note('B'); note('C');
  const [net] = s.pendingNet();
  assert.deepEqual([net.op, net.before.notes, net.after.notes, net.seqs.length, net.saves.length], ['update', 'A', 'C', 2, 2]);
  assert.deepEqual(s.revert(net.seqs), { reverted: 2, kept: [] });
  assert.equal(s.get('SELECT notes FROM items WHERE id = 1').notes, 'A');
  note('B'); note('A');
  assert.equal(s.pendingReviews().length, 0);
  // the user set it back in between: only what the agent did after that counts
  note('B'); s.tx('web', () => s.run("UPDATE items SET notes = 'mine' WHERE id = 1")); note('B');
  assert.equal(s.pendingNet()[0].before.notes, 'mine');
  s.revert(s.pendingNet()[0].seqs);
  assert.equal(s.get('SELECT notes FROM items WHERE id = 1').notes, 'mine');
  // a new tag on an item that was accepted stays, everything else goes, and it says so
  s.agentWrite("INSERT INTO tags(label, summary, position) VALUES ('Uni', 'x', 9)");
  s.markReviewed(s.agentWrite("INSERT INTO item_tags VALUES (1, 'Uni')") && s.get('SELECT max(id) AS i FROM saves').i);
  note('again');
  const r = s.revert(s.pendingNet().flatMap(c => c.seqs));
  assert.equal(r.reverted, 1);
  assert.match(r.kept.join(), /The tag “Uni” stays: #1 .* still uses it/);
  assert.throws(() => s.revert(s.pendingNet().flatMap(c => c.seqs)), /Uni/);
  assert.equal(s.get('SELECT is_revert FROM saves ORDER BY id DESC LIMIT 1').is_revert, 1);
});

test('the user can undo a save of their own', () => {
  const s = fresh();
  s.tx('web', () => s.run("UPDATE items SET state = 'done' WHERE id = 1"));
  s.undo(s.lastSave);
  assert.equal(s.get('SELECT state FROM items WHERE id = 1').state, 'open');
  s.agentWrite("UPDATE items SET notes = 'x' WHERE id = 1");
  assert.throws(() => s.undo(s.lastSave), /no longer/);
});
