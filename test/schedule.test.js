// Aims, undated chain steps, turning to-dos into scheduled items, rejecting and deleting, and the upgrade from schema 1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/db.js';
import { Domain } from '../src/domain.js';
import { createItem, updateItem, setChain, setWait, setOccurrence } from '../src/writes.js';

const open = () => { const s = new Store(':memory:'); return { s, d: new Domain(s), web: fn => s.tx('web', fn), agent: fn => s.agentTx(undefined, fn) }; };
const on = (at_date, kind = 'aim') => ({ kind, at_date });
const later = { kind: 'result', at_date: null };
const order = (d, id) => d.getItem(id).chain.steps.map(x => x.title);
const count = (s, t) => s.get(`SELECT count(*) AS n FROM ${t}`).n;

// Text the tax office (aim, dated) -> Answer (undated) -> Tax advisor (undated) -> Tax return (due, dated)
function taxChain({ s, web }) {
  const text = web(() => createItem(s, { title: 'Text', schedule: on('2099-01-05') }));
  const answer = web(() => createItem(s, { title: 'Answer', type: 'commitment', schedule: later, chain: { with_id: text } }));
  const advisor = web(() => createItem(s, { title: 'Advisor', schedule: { kind: 'aim' }, chain: { with_id: text } }));
  const ret = web(() => createItem(s, { title: 'Return', schedule: on('2099-07-31', 'due'), chain: { with_id: text } }));
  return { text, answer, advisor, ret };
}

test('undated steps hang below a dated one, dated steps can follow, and each comes up when the ones before are closed', () => {
  const c = open(), { s, d, web } = c, { text, answer, advisor, ret } = taxChain(c);
  assert.deepEqual(order(d, text), ['Text', 'Answer', 'Advisor', 'Return']);
  assert.deepEqual(d.overview().steps_needing_a_date, []);
  assert.equal(d.agenda({ from: '2099-01-01', to: '2099-12-31', steps: true }).items.length, 2);   // undated ones take no day
  web(() => updateItem(s, text, { state: 'done' }));
  assert.deepEqual(d.overview().steps_needing_a_date.map(i => i.id), [answer]);
  const org = Number(web(() => s.run("INSERT INTO contacts(kind, name) VALUES ('org', 'Tax office')").lastInsertRowid));
  web(() => setWait(s, answer, { contact_id: org, follow_up_on: '2099-02-01' }));
  assert.deepEqual(d.overview().steps_needing_a_date, []);                                        // waiting is an answer too
  assert.equal(d.agenda({ from: '2099-02-01', to: '2099-02-01', steps: true }).items[0].id, answer);   // listed on the day to chase them
  web(() => updateItem(s, answer, { state: 'dropped' }));
  assert.deepEqual(d.overview().steps_needing_a_date.map(i => i.id), [advisor]);
  web(() => updateItem(s, advisor, { schedule: on('2099-03-01', 'event') }));
  assert.deepEqual(order(d, text), ['Text', 'Answer', 'Advisor', 'Return']);
  assert.equal(d.itemMap()[ret].is_next, false);
});

test('an undated step needs a dated one before it, at the start, when leaving and when a date goes', () => {
  const c = open(), { s, d, web } = c;
  const no = (fn, re) => assert.throws(() => web(fn), re);
  no(() => createItem(s, { title: 'x', type: 'commitment', schedule: later }), /always has a date/);
  const { text, answer, advisor } = taxChain(c);
  no(() => setChain(s, answer, { leave: true }), /no date yet/);
  no(() => setChain(s, text, { leave: true }), /can only follow one with a date/);
  no(() => updateItem(s, text, { schedule: { kind: 'aim', at_date: null } }), /can only follow one with a date/);
  no(() => updateItem(s, text, { schedule: { kind: 'aim' } }), /say the date too/);               // left out is not "take it away"
  no(() => updateItem(s, answer, { recurrence: { unit: 'week' } }), /repeat needs a date/);
  no(() => updateItem(s, answer, { schedule: { kind: 'aim', at_date: null, at_time: '10:00' } }), /needs a start date/);
  web(() => setChain(s, advisor, { after_id: text }));
  assert.deepEqual(order(d, text), ['Text', 'Advisor', 'Answer', 'Return']);
  no(() => setChain(s, answer, { after_id: 0 }), /can only follow/);
  no(() => setChain(s, text, { after_id: answer }), /can only follow/);
  web(() => s.deleteItem(text, 'Text'));                                                            // deleting the dated one is allowed: the next comes up
  assert.deepEqual(d.overview().steps_needing_a_date.map(i => i.id), [advisor]);
});

test('the last step left keeps its chain only while it has no date', () => {
  const { s, d, web, agent } = open();
  const a = web(() => createItem(s, { title: 'A', schedule: on('2099-01-01') }));
  const b = web(() => createItem(s, { title: 'B', schedule: later, chain: { with_id: a } }));
  web(() => s.deleteItem(a, 'A'));
  assert.equal(count(s, 'chains'), 1);
  agent(() => updateItem(s, b, { schedule: on('2099-02-01', 'result') }));
  assert.equal(count(s, 'chains'), 0);
  s.revertSave(s.pendingReviews()[0].save_id);
  assert.equal(count(s, 'chains'), 1); assert.equal(d.itemMap()[b].is_next, true);
});

test('dated steps stay in date order; what hangs below one moves with it', () => {
  const c = open(), { s, d, web } = c, { text, answer, ret } = taxChain(c);
  web(() => createItem(s, { title: 'Reminder', schedule: on('2099-06-01'), chain: { with_id: ret } }));
  assert.deepEqual(order(d, text), ['Text', 'Answer', 'Advisor', 'Reminder', 'Return']);
  web(() => updateItem(s, text, { schedule: on('2099-06-15') }));
  assert.deepEqual(order(d, text), ['Reminder', 'Text', 'Answer', 'Advisor', 'Return']);
  assert.throws(() => web(() => setChain(s, ret, { after_id: d.getItem(text).chain.steps[0].id })), /order of their dates/);
  for (let k = 0; k < 60; k++) web(() => createItem(s, { title: 'n' + k, schedule: { kind: 'aim' }, chain: { with_id: text, after_id: text } }));   // always into the same gap
  assert.deepEqual(order(d, text).slice(0, 4), ['Reminder', 'Text', 'n59', 'n58']);
  assert.deepEqual(order(d, text).slice(-3), ['Answer', 'Advisor', 'Return']);
});

test('a to-do becomes a scheduled item and keeps everything; an agent doing it can be reverted, but not turn it back', () => {
  const { s, d, web, agent } = open();
  const a = web(() => createItem(s, { title: 'Call the bank', notes: 'n', position: 1 }));
  web(() => s.run("INSERT INTO tags(label, position) VALUES ('Money', 1)")); web(() => updateItem(s, a, { tags: ['Money'] }));
  assert.throws(() => web(() => updateItem(s, a, { type: 'commitment' })), /give it a schedule/);
  assert.throws(() => web(() => updateItem(s, a, { schedule: on('2099-01-01') })), /pass type commitment/);
  agent(() => updateItem(s, a, { type: 'commitment', schedule: on('2099-01-01') }));
  assert.equal(d.getItem(a).kind, 'aim'); assert.deepEqual(d.getItem(a).tags, ['Money']); assert.equal(d.todos().todos.length, 0);
  assert.throws(() => agent(() => s.run("UPDATE items SET type = 'todo' WHERE id = ?", a)), /cannot become a to-do/);
  s.revertSave(s.pendingReviews()[0].save_id);
  assert.equal(d.itemMap()[a].type, 'todo'); assert.equal(d.itemMap()[a].position, 1);
  assert.equal(count(s, 'schedules'), 0); assert.equal(s.pendingReviews().length, 0);
});

test("rejecting an agent's scheduled draft works from the pane and from Review, also when chained, repeating or waiting", () => {
  for (const how of ['reject', 'revert']) {
    const { s, d, web, agent } = open();
    const first = web(() => createItem(s, { title: 'Mine', schedule: on('2099-01-01', 'due') }));
    const org = Number(web(() => s.run("INSERT INTO contacts(kind, name) VALUES ('org', 'Office')").lastInsertRowid));
    let id;
    agent(() => { id = createItem(s, { title: 'Draft', summary: 's', schedule: on('2099-01-05', 'due'), recurrence: { unit: 'week' }, chain: { with_id: first }, wait: { contact_id: org, follow_up_on: '2099-01-02' } }); setOccurrence(s, id, '2099-01-12', 'done'); });
    if (how === 'reject') web(() => s.rejectDraft(id)); else s.revertSave(s.pendingReviews()[0].save_id);
    assert.equal(d.itemMap()[id], undefined, how);
    assert.deepEqual([count(s, 'chains'), count(s, 'schedules'), count(s, 'waits'), count(s, 'occurrences')], [0, 1, 0, 0]);
    assert.equal(s.pendingReviews().length, 0);
    assert.equal(s.get('SELECT count(*) AS n FROM changes WHERE item_id = ?', id).n, 0);
  }
});

test('deleting for good: the user only, naming the title; its history goes and only the name stays in the log', () => {
  const { s, d, web, agent } = open();
  const a = web(() => createItem(s, { title: 'Secret', notes: 'private words', schedule: on('2099-01-01'), recurrence: { unit: 'day' } }));
  web(() => setOccurrence(s, a, '2099-01-02', 'done'));
  assert.throws(() => web(() => s.deleteItem(a, 'Other')), /is called/);
  assert.throws(() => agent(() => s.removeItem(a)), /only the user/);
  assert.throws(() => s.tx('system', () => s.removeItem(a)), /only the user/);
  web(() => s.deleteItem(a, 'Secret'));
  assert.equal(d.itemMap()[a], undefined);
  assert.ok(!JSON.stringify(s.all('SELECT * FROM changes')).includes('private words'));
  assert.deepEqual(d.changes({}).changes.map(c => [c.op, c.table, c.row_data?.title]), [['delete', 'items', 'Secret']]);
  assert.throws(() => web(() => s.deleteItem(a, 'Secret')), /deleted already/);
  const b = web(() => createItem(s, { title: 'Next' }));
  assert.ok(b > a);                                                                                 // its number is not given out again
});

test('a repeat with recorded dates cannot lose them by accident', () => {
  const { s, web } = open();
  const a = web(() => createItem(s, { title: 'Weekly', schedule: on('2099-01-05', 'due'), recurrence: { unit: 'week' } }));
  web(() => setOccurrence(s, a, '2099-01-12', 'done'));
  for (const change of [{ recurrence: null }, { recurrence: { unit: 'day' } }, { schedule: on('2099-01-06', 'due') }])
    assert.throws(() => web(() => updateItem(s, a, change)), /already marked/);
  assert.throws(() => web(() => updateItem(s, a, { recurrence: { unit: 'week', until_date: '2099-01-01' } })), /ends before/);
  web(() => updateItem(s, a, { recurrence: { unit: 'week', until_date: '2099-02-02' } }));
});

test('upgrade from schema 1: every row, counter and pending agent change survives; the result equals a fresh database', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-v1-')), file = path.join(dir, 'life.db');
  const { config } = await import('../src/config.js');
  const backups = config.backupDir; config.backupDir = path.join(dir, 'backups');
  try {
    const old = new DatabaseSync(file);
    old.function('app_actor', () => 'web'); old.function('app_tx', () => 1); old.function('app_home_tz', { deterministic: true }, () => 'UTC');
    old.exec(fs.readFileSync(new URL('./fixtures/schema-v1.sql', import.meta.url), 'utf8'));
    old.exec(`PRAGMA user_version = 1;
      INSERT INTO chains(id) VALUES (4);
      INSERT INTO items(id, title, type, state) VALUES (1, 'Later', 'commitment', 'open'), (2, 'Sooner', 'commitment', 'done'), (3, 'Alone', 'commitment', 'open'), (7, 'Todo', 'todo', 'open'), (8, 'No row', 'todo', 'open');
      INSERT INTO schedules(item_id, kind, at_date, chain_id) VALUES (1, 'due', '2027-02-01', 4), (2, 'event', '2027-01-01', 4), (3, 'result', '2027-01-05', NULL);
      INSERT INTO recurrences VALUES (3, 'week', 1, NULL); INSERT INTO occurrences VALUES (3, '2027-01-12', 'done');
      INSERT INTO contacts(id, kind, name) VALUES (5, 'org', 'Office');
      INSERT INTO waits(item_id, contact_id, since, follow_up_on, ended_on) VALUES (2, 5, '2026-12-01', '2026-12-05', '2026-12-03');`.replace("INSERT INTO waits", "UPDATE items SET state = 'open' WHERE id = 2; INSERT INTO waits") + `
      UPDATE items SET state = 'done' WHERE id = 2;
      INSERT INTO todos VALUES (7, 1);
      INSERT INTO saves(id, actor) VALUES (1, 'web'), (2, 'agent');
      INSERT INTO changes(save_id, tbl, row_key, item_id, op, before, after) VALUES
        (2, 'schedules', '1', 1, 'update', '{"item_id":1,"kind":"due","at_date":"2027-01-20","at_time":null,"end_date":null,"end_time":null,"tz":"UTC","certainty":"fixed","chain_id":4}',
         '{"item_id":1,"kind":"due","at_date":"2027-02-01","at_time":null,"end_date":null,"end_time":null,"tz":"UTC","certainty":"fixed","chain_id":4}');
      UPDATE sqlite_sequence SET seq = 40 WHERE name = 'items';`);
    old.close();
    const log = console.log; console.log = () => {};
    let s; try { s = new Store(file); } finally { console.log = log; }
    const d = new Domain(s), shape = x => x.all("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite%' ORDER BY 1, 2");
    assert.deepEqual(shape(s), shape(new Store(':memory:')));
    assert.deepEqual(order(d, 1), ['Sooner', 'Later']);
    assert.deepEqual(d.todos().todos.map(t => t.id), [7, 8]);
    assert.equal(count(s, 'occurrences'), 1); assert.equal(count(s, 'waits'), 1);
    assert.equal(s.maxSeq(), 1);
    s.revert([1]);                                                                                  // logged before chain places existed
    assert.equal(s.get('SELECT at_date FROM schedules WHERE item_id = 1').at_date, '2027-01-20');
    assert.equal(s.tx('web', () => createItem(s, { title: 'New' })), 41);                           // ids go on where they were
    assert.deepEqual(fs.readdirSync(config.backupDir), ['before-schema-2.db']);
    s.db.close();
    new Store(file).db.close();                                                                     // the second start finds nothing to do

    // a database that cannot be upgraded stays as it was
    const bad = path.join(dir, 'bad.db'); fs.copyFileSync(path.join(config.backupDir, 'before-schema-2.db'), bad);
    const b = new DatabaseSync(bad); b.exec('ALTER TABLE tags ADD COLUMN extra TEXT'); b.close();
    assert.throws(() => new Store(bad), /nothing was changed.*tags\.extra/);
    const again = new DatabaseSync(bad); assert.equal(again.prepare('PRAGMA user_version').get().user_version, 1); assert.equal(again.prepare('SELECT count(*) AS n FROM items').get().n, 5); again.close();
  } finally { config.backupDir = backups; fs.rmSync(dir, { recursive: true, force: true }); }
});
