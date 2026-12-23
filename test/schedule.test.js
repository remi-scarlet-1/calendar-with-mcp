// Aims, undated chain steps, turning to-dos into scheduled items, rejecting and deleting, and the upgrade from schema 1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/db.js';
import { Domain } from '../src/domain.js';
import { today, addDays } from '../src/dates.js';
import { apiRoutes } from '../src/api.js';
import { createItem, updateItem, setChain, setWait, endWait, setOccurrence, splitSeries, setAlerts, orderTodos, saveTag } from '../src/writes.js';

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
  web(() => updateItem(s, text, { schedule: { kind: 'aim' } }));                                     // left out is not "take it away"
  assert.equal(d.itemMap()[text].at_date, '2099-01-05');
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
    agent(() => { id = createItem(s, { title: 'Draft', summary: 's', schedule: on('2099-01-05', 'due'), recurrence: { unit: 'week' }, chain: { with_id: first }, wait: { contact_id: org, follow_up_on: '2099-01-02' } }); setOccurrence(s, id, '2099-01-12', { state: 'done' }); });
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
  web(() => setOccurrence(s, a, '2099-01-02', { state: 'done' }));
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
  web(() => setOccurrence(s, a, '2099-01-12', { state: 'done' }));
  for (const change of [{ recurrence: null }, { recurrence: { unit: 'day' } }, { schedule: on('2099-01-06', 'due') }])
    assert.throws(() => web(() => updateItem(s, a, change)), /already marked/);
  const next = web(() => splitSeries(s, a, { schedule: { at_date: '2099-01-20', at_time: '10:00' } }));   // but it can go on as a new item
  const got = s.get('SELECT at_date, at_time, kind, unit, every, until_date FROM item_view WHERE id = ?', next);
  assert.deepEqual(got, { at_date: '2099-01-20', at_time: '10:00', kind: 'due', unit: 'week', every: 1, until_date: null });
  assert.equal(s.get('SELECT until_date FROM recurrences WHERE item_id = ?', a).until_date, '2099-01-19');
  assert.throws(() => web(() => splitSeries(s, a, { schedule: { at_date: '2099-01-10' } })), /already marked/);
  assert.throws(() => web(() => updateItem(s, a, { recurrence: { unit: 'week', until_date: '2099-01-01' } })), /ends before/);
  web(() => updateItem(s, a, { recurrence: { unit: 'week', until_date: '2099-02-02' } }));
});

test('monthly on the 31st is the last day of shorter months, in the app and in the database', () => {
  const { s, d, web } = open();
  const a = web(() => createItem(s, { title: 'Rent', schedule: on('2099-01-31', 'due'), recurrence: { unit: 'month' } }));
  assert.deepEqual(d.agenda({ from: '2099-01-01', to: '2099-06-01' }).items.map(i => i.date.slice(5)), ['01-31', '02-28', '03-31', '04-30', '05-31']);
  for (const day of ['2099-02-28', '2099-04-30', '2099-12-31']) web(() => setOccurrence(s, a, day, { state: 'done' }));
  assert.throws(() => web(() => setOccurrence(s, a, '2099-03-03', { state: 'done' })), /not a date of this series/);
  const b = web(() => createItem(s, { title: 'Leap', schedule: on('2096-02-29', 'event'), recurrence: { unit: 'year' } }));
  assert.deepEqual(d.seriesRows(d.itemMap()[b], '2096-01-01', '2101-01-01').map(r => r.on), ['2096-02-29', '2097-02-28', '2098-02-28', '2099-02-28', '2100-02-28']);
  web(() => setOccurrence(s, b, '2097-02-28', { state: 'done' }));
});

test('one date of a series moves alone, keeps its length, and can be closed and moved back', () => {
  const { s, d, web, agent } = open();
  const a = web(() => createItem(s, { title: 'Course', schedule: { kind: 'event', at_date: '2099-01-05', at_time: '22:30', end_time: '23:30' }, recurrence: { unit: 'week' } }));
  const month = () => d.agenda({ from: '2099-01-01', to: '2099-01-31', include_closed: true }).items.map(i => [i.date.slice(5), i.time, i.end_date?.slice(5) ?? null, i.end_time, i.moved_from?.slice(5) ?? null, i.occurrence ?? 'open']);
  web(() => setOccurrence(s, a, '2099-01-12', { date: '2099-01-14', time: '23:15' }));
  assert.deepEqual(month()[1], ['01-14', '23:15', '01-15', '00:15', '01-12', 'open']);
  assert.equal(month().length, 4);
  web(() => setOccurrence(s, a, '2099-01-12', { state: 'done' }));                                    // closing leaves it where it moved
  assert.deepEqual(month()[1].slice(-2), ['01-12', 'done']);
  web(() => setOccurrence(s, a, '2099-01-12', { state: 'open', date: null }));
  assert.deepEqual(month()[1], ['01-12', '22:30', null, '23:30', null, 'open']); assert.equal(count(s, 'occurrences'), 0);
  web(() => setOccurrence(s, a, '2099-01-26', { date: '2099-02-03' }));                                // out of the range asked for, into the next
  assert.equal(month().length, 3); assert.equal(d.agenda({ from: '2099-02-03', to: '2099-02-03' }).items[0].series_date, '2099-01-26');
  agent(() => setOccurrence(s, a, '2099-01-19', { date: '2099-01-20' }));
  s.revertSave(s.pendingReviews()[0].save_id);
  assert.equal(month()[2][0], '01-19');
  web(() => setOccurrence(s, a, '2099-01-26', { date: null }));
  web(() => updateItem(s, a, { state: 'done' }));                                                      // a closed series has no dates ahead
  assert.equal(d.agenda({ from: '2099-02-01', to: '2099-03-01', include_closed: true }).items.length, 0);
});

test('alerts of its own: set, silenced, cleared, gone with the date; a scheduled item can go back to the to-dos', () => {
  const { s, d, web, agent } = open();
  const a = web(() => createItem(s, { title: 'Exam', notes: 'room 5', schedule: on('2099-01-05', 'event'), alerts: [1440, 60, 60] }));
  assert.deepEqual(d.getItem(a).alerts, [60, 1440]);
  web(() => updateItem(s, a, { alerts: [] })); assert.deepEqual(d.getItem(a).alerts, []);
  web(() => updateItem(s, a, { alerts: null })); assert.equal(d.getItem(a).alerts, null);
  assert.throws(() => web(() => updateItem(s, a, { alerts: [50000] })), /4 weeks/);
  assert.throws(() => web(() => createItem(s, { title: 'loose', alerts: [10] })), /to-do has no date/);
  agent(() => updateItem(s, a, { alerts: [30] }));
  s.revertSave(s.pendingReviews()[0].save_id); assert.equal(d.getItem(a).alerts, null);
  web(() => updateItem(s, a, { alerts: [30] }));
  web(() => updateItem(s, a, { type: 'todo' }));
  assert.equal(d.getItem(a).type, 'todo'); assert.equal(d.getItem(a).fields.notes, 'room 5'); assert.equal(count(s, 'alerts'), 0); assert.equal(d.todos().todos.length, 1);
  const c = taxChain({ s, web });
  web(() => updateItem(s, c.answer, { type: 'todo' })); assert.deepEqual(order(d, c.text), ['Text', 'Advisor', 'Return']);
  assert.throws(() => web(() => updateItem(s, c.text, { type: 'todo' })), /can only follow one with a date/);
});

test("undoing an agent's changes after the user went on: theirs stays, chains stay whole, all or nothing", () => {
  const { s, d, web, agent } = open();
  const a = web(() => createItem(s, { title: 'Dentist', schedule: { kind: 'event', at_date: '2099-01-05', at_time: '09:00' } }));
  const b = web(() => createItem(s, { title: 'Before', schedule: on('2099-01-01') }));
  agent(() => updateItem(s, a, { schedule: { kind: 'event', at_date: '2099-01-08', at_time: '14:30' } }));
  web(() => updateItem(s, a, { schedule: { kind: 'event', at_date: '2099-01-08', at_time: '16:15' } }));
  agent(() => setChain(s, a, { with_id: b }));
  s.revert(s.pendingReviews().map(c => c.seq));
  assert.deepEqual(s.get('SELECT at_date, at_time, chain_id, chain_pos FROM schedules WHERE item_id = ?', a), { at_date: '2099-01-05', at_time: '16:15', chain_id: null, chain_pos: null });
  assert.equal(count(s, 'chains'), 0); assert.equal(s.pendingReviews().filter(c => !c.undone).length, 0);
  assert.throws(() => s.agentTx(s.maxSeq() + 1, () => updateItem(s, a, { notes: 'x' })), /never given out/);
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
      INSERT INTO items(id, title, type, state) VALUES (9, 'Rent', 'commitment', 'open'); INSERT INTO schedules(item_id, kind, at_date) VALUES (9, 'due', '2027-01-31');
      INSERT INTO recurrences VALUES (9, 'month', 1, NULL); INSERT INTO occurrences VALUES (9, '2027-01-31', 'done'), (9, '2027-03-03', 'dropped'), (9, '2027-03-31', 'done');
      INSERT INTO tags(label, position) VALUES ('Money', 1); INSERT INTO item_tags VALUES (9, 'money');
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
    assert.equal(count(s, 'occurrences'), 4); assert.equal(count(s, 'waits'), 1);
    assert.deepEqual(s.all('SELECT on_date, state FROM occurrences WHERE item_id = 9').map(o => o.on_date + o.state), ['2027-01-31done', '2027-02-28dropped', '2027-03-31done']);   // the 3 March of old is 28 February now
    assert.deepEqual(d.itemMap()[9].tags, ['Money']);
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
    const again = new DatabaseSync(bad); assert.equal(again.prepare('PRAGMA user_version').get().user_version, 1); assert.equal(again.prepare('SELECT count(*) AS n FROM items').get().n, 6); again.close();
  } finally { config.backupDir = backups; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a change to a schedule keeps what it does not mention, and an event its length', () => {
  const { s, web } = open(), sched = id => { const { at_date, at_time, end_date, end_time, tz, certainty } = s.get('SELECT * FROM schedules WHERE item_id = ?', id); return [at_date, at_time, end_date, end_time, tz, certainty]; };
  const make = schedule => web(() => createItem(s, { title: 'x', schedule })), set = (id, schedule) => { web(() => updateItem(s, id, { schedule })); return sched(id); };
  const call = make({ kind: 'event', at_date: '2099-01-10', at_time: '18:30', end_time: '19:15', tz: 'America/New_York' });
  assert.deepEqual(set(call, { at_date: '2099-01-11' }), ['2099-01-11', '18:30', null, '19:15', 'America/New_York', 'fixed']);
  assert.deepEqual(set(call, { at_time: '23:30' }), ['2099-01-11', '23:30', '2099-01-12', '00:15', 'America/New_York', 'fixed']);
  assert.deepEqual(set(call, { at_time: null }).slice(0, 4), ['2099-01-11', null, '2099-01-12', null]);
  const trip = make({ kind: 'event', at_date: '2099-02-01', end_date: '2099-02-03' });
  assert.deepEqual(set(trip, { at_date: '2099-02-05' }).slice(0, 4), ['2099-02-05', null, '2099-02-07', null]);
  const some = make({ kind: 'event', at_date: '2099-03-01', end_date: '2099-03-20', certainty: 'window' });
  assert.deepEqual(set(some, { at_date: '2099-03-09', at_time: '10:00' }), ['2099-03-09', '10:00', null, null, 'UTC', 'fixed']);   // now the day is known
});

test('a repeat on weekdays leaves out Saturday and Sunday', () => {
  const { s, d, web } = open();
  const a = web(() => createItem(s, { title: 'Approvals', schedule: on('2099-01-01', 'due'), recurrence: { unit: 'weekday' } }));   // a Thursday
  assert.deepEqual(d.agenda({ from: '2099-01-01', to: '2099-01-07' }).items.map(i => i.date), ['2099-01-01', '2099-01-02', '2099-01-05', '2099-01-06', '2099-01-07']);
  web(() => setOccurrence(s, a, '2099-01-05', { state: 'done' }));
  assert.throws(() => web(() => setOccurrence(s, a, '2099-01-03', { state: 'done' })), /not a date of this series; the nearest/);
  assert.throws(() => web(() => s.run("INSERT INTO occurrences(item_id, on_date, state) VALUES (?, '2099-01-04', 'done')", a)), /not a date of this series/);
  assert.throws(() => web(() => createItem(s, { title: 'x', schedule: on('2099-01-03', 'due'), recurrence: { unit: 'weekday' } })), /starts on one/);
  assert.throws(() => web(() => createItem(s, { title: 'x', schedule: on('2099-01-01', 'due'), recurrence: { unit: 'weekday', every: 2 } })), /every one of them/);
});

test('a series that moves to a later weekday loses the old day of that week', () => {
  const { s, d, web } = open();
  const a = web(() => createItem(s, { title: 'Tutorial', schedule: on('2099-01-05', 'event'), recurrence: { unit: 'week' } }));
  web(() => setOccurrence(s, a, '2099-01-05', { state: 'done' }));
  web(() => splitSeries(s, a, { schedule: { at_date: '2099-01-20' }, instead_of: '2099-01-19' }));
  assert.deepEqual(d.agenda({ from: '2099-01-06', to: '2099-01-28' }).items.map(i => i.date), ['2099-01-12', '2099-01-20', '2099-01-27']);
});

test('what an agent adds after an item is judged on its own', () => {
  const { s, web, agent, d } = open();
  let a, b; agent(() => { a = createItem(s, { title: 'Inspection', summary: 'x', schedule: on('2099-01-05', 'due') }); });
  agent(() => { b = createItem(s, { title: 'Pick up', summary: 'x', schedule: later, chain: { with_id: a } }); });
  assert.deepEqual([...new Set(s.pendingNet().map(c => c.item_id))], [a, b]);
  assert.equal(s.acceptItem(a).also_items.length, 0);
  assert.equal(d.itemMap()[b].draft, 1);
  assert.throws(() => s.revert(s.all("SELECT seq FROM change_log WHERE tbl = 'schedules' AND op = 'update' AND item_id = ?", a).map(r => r.seq)), /follows this one/);
  s.revert([], [b]); assert.equal(d.itemMap()[a].chain_id, null);
  assert.match(d.rejected('pick it up')[0], /Pick up: your draft, rejected/);
});

test('later steps typed while creating hang below the new item, in order and with its tags', async () => {
  const { s, d, web } = open(), routes = apiRoutes(s, d);
  web(() => s.run("INSERT INTO tags(label, position) VALUES ('Taxes', 99)"));
  const create = async body => {
    let code, out; const res = { writeHead: c => { code = c; }, end: t => { out = JSON.parse(t); } };
    await routes({ method: 'POST' }, res, new URL('http://x/api/items'), body);
    return { code, out };
  };
  const { code, out } = await create({ title: 'Text', type: 'commitment', tags: ['Taxes'], schedule: on('2099-01-05'), steps: ['Answer', '  ', 'Advisor'] });
  assert.equal(code, 200);
  assert.deepEqual(order(d, out.id), ['Text', 'Answer', 'Advisor']);
  assert.equal(count(s, 'item_tags'), 3);
  assert.equal((await create({ title: 'Loose', type: 'todo', steps: ['x'] })).code, 400);
  assert.equal(count(s, 'items'), 3);                                                          // all or nothing
});

test('accepting an item leaves nothing of it to judge, also when one agent write undid another', () => {
  const { s, web, agent } = open(), id = web(() => createItem(s, { title: 'Letter', schedule: on('2099-01-05') }));
  agent(() => updateItem(s, id, { summary: 'a' }));
  agent(() => updateItem(s, id, { schedule: { at_date: '2099-01-09' } }));
  agent(() => updateItem(s, id, { schedule: { at_date: '2099-01-05' } }));
  assert.equal(s.pendingNet(id).length, 1);
  s.acceptItem(id);
  assert.deepEqual([s.pendingNet(id), s.pendingRaw(id)], [[], []]);
});

test('a day that becomes known loses the range it was in', () => {
  const { s, d, web } = open();
  const id = web(() => createItem(s, { title: 'Result', schedule: { kind: 'result', certainty: 'window', at_date: '2099-01-05', end_date: '2099-01-20' } }));
  web(() => updateItem(s, id, { schedule: { certainty: 'fixed', at_date: '2099-01-12' } }));
  assert.deepEqual([d.itemMap()[id].at_date, d.itemMap()[id].end_date ?? null], ['2099-01-12', null]);
});

test('search: something with some of the words when nothing has them all, and it says so', () => {
  const { s, d, web } = open();
  web(() => createItem(s, { title: 'Passport renewal', schedule: on('2099-01-05') }));
  assert.equal(d.search('passport renewal').note, undefined);
  const r = d.search('passport submarine captain');
  assert.equal(r.hits[0].title, 'Passport renewal'); assert.match(r.note, /some of them/);
});

test('undo takes back a whole action: what it created, linked and moved; not once it was worked on', () => {
  const { s, d, web } = open(), snap = () => JSON.stringify(['items', 'schedules', 'chains', 'contacts', 'waits', 'todos', 'recurrences'].map(t => s.all(`SELECT * FROM ${t}`)));
  const base = web(() => createItem(s, { title: 'Base', schedule: on('2099-01-05') })), empty = snap();
  web(() => createItem(s, { title: 'New', schedule: { kind: 'aim' }, chain: { with_id: base } }));
  s.undo(s.undoable); assert.equal(snap(), empty);                                               // with the chain it started
  const { text, answer, ret } = taxChain({ s, web }), chained = snap();
  web(() => setChain(s, ret, { leave: true })); s.undo(s.undoable); assert.equal(snap(), chained);
  web(() => setChain(s, answer, { after_id: ret })); s.undo(s.undoable); assert.equal(snap(), chained);
  const org = web(() => Number(s.run("INSERT INTO contacts(kind, name) VALUES ('org', 'Office')").lastInsertRowid)), first = s.undoable;
  web(() => setWait(s, text, { contact_id: org, follow_up_on: '2099-01-09' }));
  s.undo([first, s.undoable]); assert.equal(snap(), chained);
  const rep = web(() => createItem(s, { title: 'Rent', schedule: on('2099-01-01'), recurrence: { unit: 'month' } })), series = snap();
  web(() => splitSeries(s, rep, { schedule: { at_date: '2099-03-03' } })); s.undo(s.undoable); assert.equal(snap(), series);
  const made = web(() => createItem(s, { title: 'Note', type: 'todo' })), save = s.undoable;
  web(() => updateItem(s, made, { summary: 'x' }));
  assert.throws(() => s.undo(save), /no longer/);
  s.undo(s.undoable); s.undo(save); assert.equal(d.itemMap()[made], undefined);                    // the edit undone first, then the item itself
  const made2 = web(() => createItem(s, { title: 'Note', type: 'todo' }));
  const was = s.undoable; web(() => s.deleteItem(made2, 'Note')); assert.equal(s.undoable, was);  // for good is for good
  assert.equal(d.itemMap()[made2], undefined);
});

test('a series that would start after some of its own dates is refused, unless it really starts later', () => {
  const { s, d, web } = open(), id = web(() => createItem(s, { title: 'Invoice', schedule: on('2099-01-05', 'due'), recurrence: { unit: 'month' } }));
  assert.throws(() => web(() => updateItem(s, id, { schedule: { at_date: '2099-02-10' } })), /would drop its dates before that \(2099-01-05, 2099-02-05\)/);
  web(() => updateItem(s, id, { schedule: { at_date: '2099-01-10' } }));
  web(() => updateItem(s, id, { schedule: { at_date: '2099-04-10', whole: true } }));
  assert.equal(d.itemMap()[id].at_date, '2099-04-10');
});

test('accepting an item takes the new tag and contact it uses along, and is no conflict for the agent', () => {
  const { s, web, agent } = open(); let id, org;
  agent(() => s.run("INSERT INTO tags(label, summary, position) VALUES ('Uni', 'x', 1), ('Other', 'y', 2)"));
  const tagSave = s.lastSave;
  agent(() => { org = Number(s.run("INSERT INTO contacts(kind, name, summary) VALUES ('org', 'Office', 'x')").lastInsertRowid); });
  agent(() => { id = createItem(s, { title: 'Exam', summary: 'x', schedule: on('2099-01-05'), tags: ['Uni'], wait: { contact_id: org, follow_up_on: '2099-01-02' } }); });
  const seen = s.maxSeq();
  s.acceptItem(id);
  assert.deepEqual(s.pendingNet(), []); assert.ok(tagSave);
  s.agentTx(seen, () => updateItem(s, id, { summary: 'still fine' }));
  web(() => updateItem(s, id, { title: 'Oral exam' }));
  assert.throws(() => s.agentTx(seen, () => updateItem(s, id, { summary: 'no' })), /conflict/);
});

test('dropping a step with what follows it leaves the ones before; a later step to chase is on the Schedule; chains are found by name', async () => {
  const c = open(), { s, d, web } = c, { text, answer, advisor, ret } = taxChain(c), t = today(), api = apiRoutes(s, d);
  const org = web(() => Number(s.run("INSERT INTO contacts(kind, name) VALUES ('org', 'Office')").lastInsertRowid));
  web(() => setWait(s, advisor, { contact_id: org, follow_up_on: t }));
  assert.ok(d.agenda({ from: t, to: t, steps: true }).items.some(o => o.id === advisor));
  const chain = d.itemMap()[text].chain_id;
  web(() => s.run("UPDATE chains SET name = 'Zebra paperwork' WHERE id = ?", chain));
  assert.ok(d.search('zebra').hits.some(h => h.id === text));
  await api({ method: 'POST' }, { writeHead() {}, end() {} }, new URL(`/api/chains/${chain}/drop`, 'http://x'), { from: advisor });
  const m = d.itemMap(); assert.deepEqual([text, answer, advisor, ret].map(i => m[i].state), ['open', 'open', 'dropped', 'dropped']);
});

test('one line of an agent change goes back on its own, the other fields of the same write stay', () => {
  const { s, d, web, agent } = open(), id = web(() => createItem(s, { title: 'Letter', summary: 'old', schedule: on('2099-01-05') }));
  agent(() => updateItem(s, id, { title: 'Reply to the letter', summary: 'new', state: 'done' }));
  const seqs = s.pendingNet(id).flatMap(c => c.seqs);
  s.revert(seqs, [], ['state']);
  let i = d.itemMap()[id]; assert.deepEqual([i.title, i.summary, i.state], ['Reply to the letter', 'new', 'open']);
  s.revert(s.pendingNet(id).flatMap(c => c.seqs), [], ['summary']);
  i = d.itemMap()[id]; assert.deepEqual([i.title, i.summary], ['Reply to the letter', 'old']);
  assert.equal(s.pendingNet(id).length, 1);                                                      // the title still waits for a look
});

test('a chain that lost its first step does not stand in the way of Undo elsewhere', () => {
  const { s, d, web } = open(), first = web(() => createItem(s, { title: 'First', schedule: on('2099-01-05') })), other = web(() => createItem(s, { title: 'Other', type: 'todo' }));
  web(() => createItem(s, { title: 'Later', type: 'commitment', schedule: { kind: 'aim' }, chain: { with_id: first } }));
  web(() => s.deleteItem(first, 'First'));
  web(() => updateItem(s, other, { state: 'done' })); s.undo(s.undoable);
  assert.equal(d.itemMap()[other].state, 'open');
});

test('dragging a to-do moves only the ones it passes, never the finished ones', () => {
  const { s, web } = open(), [a, b, c, e] = ['a', 'b', 'c', 'e'].map(title => web(() => createItem(s, { title, type: 'todo' })));
  web(() => updateItem(s, b, { state: 'done' }));
  const at = s.maxSeq(); web(() => orderTodos(s, [c, a, e]));
  assert.deepEqual(s.all('SELECT item_id FROM changes WHERE seq > ? ORDER BY 1', at).map(r => r.item_id), [a, c]);
  assert.deepEqual(s.all('SELECT item_id FROM todos ORDER BY position').map(r => r.item_id), [c, b, a, e]);
});

test('a truncated change log says where to go on', () => {
  const { s, d, web } = open(); for (const title of ['a', 'b', 'c']) web(() => createItem(s, { title, type: 'todo' }));
  const seen = []; let from = 0;
  for (;;) { const r = d.changes({ since_seq: from, limit: 2 }); seen.push(...r.changes.map(c => c.seq)); if (!r.truncated) break; from = r.next_since_seq; }
  assert.equal(seen.length, s.maxSeq());
});

test('times are saved only onto the day they were typed for', async () => {
  const { s, d, web, agent } = open(), api = apiRoutes(s, d), id = web(() => createItem(s, { title: 'Visit', schedule: { ...on('2099-01-05', 'event'), at_time: '10:00' } }));
  const save = async b => { const res = { writeHead(c) { this.code = c; }, end(x) { this.body = JSON.parse(x); } }; await api({ method: 'PATCH' }, res, new URL(`/api/items/${id}`, 'http://x'), b); return res; };
  const seen = { at_date: '2099-01-05', at_time: '10:00', end_date: '', end_time: '', certainty: 'fixed' };
  agent(() => updateItem(s, id, { schedule: { at_date: '2099-01-08' } }));
  const r = await save({ schedule: { ...seen, at_time: '10:45' }, seen: { schedule: seen } });
  assert.deepEqual([r.code, r.body.stale, d.itemMap()[id].at_date], [400, true, '2099-01-08']);
  assert.equal((await save({ schedule: { ...seen, at_date: '2099-01-08', at_time: '10:45' }, seen: { schedule: { ...seen, at_date: '2099-01-08' } } })).code, 200);
  assert.deepEqual([d.itemMap()[id].at_date, d.itemMap()[id].at_time], ['2099-01-08', '10:45']);
});

test('undo works in a chain whose first step has no date (its dated one was deleted)', () => {
  for (const change of [{ schedule: on('2099-03-01') }, { type: 'todo' }]) {
    const { s, d, web } = open(), a = web(() => createItem(s, { title: 'A', schedule: on('2099-01-05') }));
    const [b, c] = ['B', 'C'].map(title => web(() => createItem(s, { title, type: 'commitment', schedule: { kind: 'aim' }, chain: { with_id: a } })));
    web(() => s.deleteItem(a, 'A'));
    const was = s.all('SELECT * FROM schedules ORDER BY item_id');
    web(() => updateItem(s, b, change)); s.undo(s.undoable);
    assert.deepEqual(s.all('SELECT * FROM schedules ORDER BY item_id'), was);
    assert.deepEqual([order(d, b), d.itemMap()[c].type], [['B', 'C'], 'commitment']);
  }
});

test('another time for a series from a day on takes the dates marked after it along', () => {
  const { s, d, web } = open(), id = web(() => createItem(s, { title: 'Shift', schedule: { ...on('2099-01-02', 'event'), at_time: '10:00', end_time: '14:00' }, recurrence: { unit: 'week', every: 1 } }));
  web(() => { setOccurrence(s, id, '2099-01-16', { state: 'dropped' }); setOccurrence(s, id, '2099-01-23', { date: '2099-01-24', time: '12:00' }); });
  assert.throws(() => web(() => splitSeries(s, id, { schedule: { at_date: '2099-01-10' } })), /already marked/);   // another weekday: they have no place there
  const next = web(() => splitSeries(s, id, { schedule: { at_date: '2099-01-09', at_time: '12:00', end_time: '16:00' } }));
  assert.deepEqual(s.all('SELECT item_id, on_date, state FROM occurrences ORDER BY on_date').map(o => ({ ...o })), [{ item_id: next, on_date: '2099-01-16', state: 'dropped' }, { item_id: next, on_date: '2099-01-23', state: 'open' }]);
  assert.equal(s.get('SELECT until_date AS u FROM recurrences WHERE item_id = ?', id).u, '2099-01-08');
  s.undo(s.undoable);
  assert.deepEqual([count(s, 'items'), s.all('SELECT DISTINCT item_id FROM occurrences').map(o => o.item_id)], [1, [id]]);
});

test('accepting a draft leaves the tag and contact that only another step of its chain uses', () => {
  const { s, web, agent } = open(), a = agent(() => createItem(s, { title: 'Apply', summary: 'x', schedule: on('2099-01-05'), draft: true })).result ?? s.get('SELECT max(id) AS m FROM items').m;
  agent(() => s.run("INSERT INTO tags(label, position) VALUES ('Licence', 1)")); agent(() => updateItem(s, a, { add_tags: ['Licence'] }));
  agent(() => createItem(s, { title: 'Collect', summary: 'x', schedule: on('2099-02-05'), chain: { with_id: a } }));
  s.acceptItem(s.get('SELECT max(id) AS m FROM items').m);
  assert.equal(s.get("SELECT count(*) AS n FROM pending_reviews WHERE tbl = 'tags'").n, 1);
});

test('an end earlier than the start means the next morning, not a whole day', () => {
  const { s, d, web } = open(), id = web(() => createItem(s, { title: 'Night shift', schedule: { ...on('2099-01-05', 'event'), at_time: '22:00', end_time: '06:00' } }));
  assert.equal(d.itemMap()[id].end_date, '2099-01-06');
  assert.throws(() => web(() => createItem(s, { title: 'Typo', schedule: { ...on('2099-01-05', 'event'), at_time: '10:00', end_time: '09:00' } })), /ends before it starts/);
});

test('reverting an agent keeps what the user did on the same thing', () => {
  const { s, d, web, agent } = open(), id = web(() => createItem(s, { title: 'Report', schedule: on('2099-01-05', 'due'), recurrence: { unit: 'week', every: 1 } }));
  agent(() => setOccurrence(s, id, '2099-01-12', { date: '2099-01-13' })); web(() => setOccurrence(s, id, '2099-01-12', { state: 'done' }));
  assert.equal(s.pendingNet(id)[0].after.state, 'open');                                         // the tick is not the agent's
  s.revert(s.pendingNet(id).flatMap(c => c.seqs));
  assert.deepEqual({ ...s.get('SELECT state, moved_date FROM occurrences') }, { state: 'done', moved_date: null });
  const todo = web(() => createItem(s, { title: 'Call', type: 'todo' }));
  agent(() => updateItem(s, todo, { type: 'commitment', schedule: on('2099-01-11') })); web(() => updateItem(s, todo, { schedule: { at_date: '2099-01-15', at_time: '14:00' } }));
  assert.throws(() => s.revert(s.pendingNet(todo).flatMap(c => c.seqs)), /you set its date yourself/);
  assert.equal(d.itemMap()[todo].at_time, '14:00');
});

test('a tag renamed and named back leaves nothing to review on its items', () => {
  const { s, web, agent } = open(); web(() => saveTag(s, { label: 'Home' })); const id = web(() => createItem(s, { title: 'Rent', type: 'todo', tags: ['Home'] }));
  const back = () => s.revert(s.pendingNet().flatMap(c => c.seqs));
  agent(() => updateItem(s, id, { remove_tags: ['Home'] })); back();
  agent(() => saveTag(s, { label: 'House', original: 'Home' })); assert.equal(s.pendingNet().filter(c => c.tbl === 'tags').length, 1); back();
  assert.deepEqual([s.pendingNet().length, s.get('SELECT tag FROM item_tags').tag], [0, 'Home']);
});

test('drafts that follow one another are rejected together in any order', () => {
  const { s, agent } = open(), ids = [agent(() => createItem(s, { title: 'A', summary: 'x', schedule: on('2099-01-05') })) && s.get('SELECT max(id) AS m FROM items').m];
  for (const title of ['B', 'C']) { agent(() => createItem(s, { title, summary: 'x', type: 'commitment', schedule: { kind: 'aim' }, chain: { with_id: ids[0] } })); ids.push(s.get('SELECT max(id) AS m FROM items').m); }
  assert.deepEqual(s.revert([], ids).kept, []);
  assert.equal(count(s, 'items'), 0);
});

test('a dropped process opens again from a step on; a wait or to-do changed elsewhere is not written over', async () => {
  const c = open(), { s, d, web, agent } = c, api = apiRoutes(s, d), { text, answer, advisor, ret } = taxChain(c);
  const call = async (method, path, b) => { const res = { writeHead(x) { this.code = x; }, end(x) { this.body = JSON.parse(x); } }; await api({ method }, res, new URL(path, 'http://x'), b); return res; };
  const chain = d.itemMap()[text].chain_id, states = () => [text, answer, advisor, ret].map(id => d.itemMap()[id].state).join();
  web(() => updateItem(s, text, { state: 'done' })); await call('POST', `/api/chains/${chain}/drop`, { from: answer });
  assert.equal(states(), 'done,dropped,dropped,dropped');
  await call('POST', `/api/chains/${chain}/reopen`, { from: answer });
  assert.equal(states(), 'done,open,open,open');
  const org = Number(web(() => s.run("INSERT INTO contacts(kind, name) VALUES ('org', 'Office')").lastInsertRowid));
  web(() => setWait(s, answer, { contact_id: org, follow_up_on: '2099-02-01' })); const wait_id = d.itemMap()[answer].wait_id;
  agent(() => endWait(s, answer));
  const r = await call('POST', '/api/waits', { item_id: answer, wait_id, contact_id: org, follow_up_on: '2099-03-01' });
  assert.deepEqual([r.code, r.body.stale, d.itemMap()[answer].wait_id], [400, true, null]);
  const todo = web(() => createItem(s, { title: 'Call', type: 'todo' })); agent(() => updateItem(s, todo, { type: 'commitment', schedule: on('2099-01-06', 'event') }));
  assert.equal((await call('PATCH', `/api/items/${todo}`, { type: 'commitment', seen: { type: 'todo' }, schedule: on('2099-01-01') })).body.stale, true);
  assert.equal(d.itemMap()[todo].at_date, '2099-01-06');
});

test('an undated step closed after its turn came keeps a place of its own, on that day; one dropped before its turn does not', async () => {
  const c = open(), { s, d, web } = c, t = today(), pause = () => new Promise(r => setTimeout(r, 5));
  const [first, second, third, fourth] = web(() => {
    const a = createItem(s, { title: 'Call', schedule: on(t) }), step = title => createItem(s, { title, type: 'commitment', schedule: later, chain: { with_id: a } });
    return [a, step('Answer'), step('Visit'), step('Invoice')];
  });
  const rows = () => d.agenda({ from: t, to: '2100-01-01', include_closed: true, steps: true }).items.map(i => [i.id, i.date, i.moved_from]);
  web(() => updateItem(s, second, { state: 'done' })); await pause();
  assert.deepEqual(rows().map(r => r[0]), [first]);                                                // done early: still below the open one
  web(() => updateItem(s, second, { state: 'open' })); web(() => updateItem(s, first, { state: 'done' })); await pause();
  const org = Number(web(() => s.run("INSERT INTO contacts(kind, name) VALUES ('org', 'Office')").lastInsertRowid));
  web(() => setWait(s, second, { contact_id: org, follow_up_on: '2099-02-01' }));
  assert.deepEqual(rows(), [[first, t, undefined], [second, '2099-02-01', undefined]]);
  web(() => updateItem(s, second, { state: 'done' })); await pause();
  assert.deepEqual(rows(), [[first, t, undefined], [second, t, undefined], [third, t, undefined]]);
  assert.equal(s.get('SELECT at_date FROM schedules WHERE item_id = ?', second).at_date, null);   // derived, not stored
  web(() => { updateItem(s, third, { state: 'dropped' }); updateItem(s, fourth, { state: 'dropped' }); }); await pause();
  assert.deepEqual(rows().map(r => r[0]), [first, second, third]);                                 // the fourth never came up
  web(() => updateItem(s, third, { state: 'open' }));
  assert.equal(d.itemMap()[third].closed_day, undefined); assert.equal(d.itemMap()[third].needs_date, true);
});

test('what is finished before its day stands on the day it was finished, with its planned day; on its day, later, or in a series it stays', async () => {
  const c = open(), { s, d, web } = c, t = today(), plus = n => addDays(t, n);
  const make = (title, schedule, more = {}) => web(() => createItem(s, { title, schedule, ...more }));
  const early = make('Early', { ...on('2099-01-05', 'event'), at_time: '10:00' }), onTime = make('On time', on(t)), late = make('Late', on(plus(-3)));
  const running = make('Running', { kind: 'event', at_date: plus(-1), end_date: plus(3) }), series = make('Series', on(plus(2), 'event'), { recurrence: { unit: 'week' } });
  const all = [early, onTime, late, running, series];
  const find = id => d.agenda({ from: plus(-10), to: '2100-01-01', include_closed: true, steps: true }).items.find(i => i.id === id), days = () => all.map(id => find(id)?.date);
  const planned = days();
  for (const state of ['done', 'dropped']) {
    for (const id of all) web(() => updateItem(s, id, { state }));
    assert.deepEqual(days(), [t, ...planned.slice(1)]);
    assert.equal(find(early).moved_from, '2099-01-05'); assert.equal(find(early).time, null); assert.equal(find(onTime).moved_from, undefined);
  }
  assert.equal(d.agenda({ from: '2099-01-05', to: '2099-01-05', include_closed: true }).items[0].id, early);   // agents still find it on its planned day
  assert.equal(s.get('SELECT at_date FROM schedules WHERE item_id = ?', early).at_date, '2099-01-05');
  web(() => updateItem(s, early, { state: 'open' })); assert.deepEqual(days(), [...planned.slice(0, 4), planned[4]]);
});
