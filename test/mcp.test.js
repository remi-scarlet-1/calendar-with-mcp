// The MCP server as an agent sees it: guide, tools, a create and the date checks (in-memory, no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../src/db.js';
import { Domain } from '../src/domain.js';
import { buildMcpServer } from '../src/mcp.js';

async function connect() {
  const store = new Store(':memory:');
  store.tx('system', () => store.run("INSERT INTO tags(label, summary, position) VALUES ('Acme Corp', 'Work', 1)"));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildMcpServer(store, new Domain(store)).connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return { error: r.isError, text: r.content[0].text, body: r.isError ? null : JSON.parse(r.content[0].text) }; };
  return { client, call };
}

test('agents get a guide, read-only reads and typed writes', async () => {
  const { client } = await connect();
  assert.match(client.getInstructions(), /call overview at the beginning/);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.filter(t => t.annotations.readOnlyHint).map(t => t.name).sort(), ['agenda', 'changes', 'get', 'overview', 'query', 'search', 'todos']);
  assert.ok(tools.every(t => t.description.length > 40 && t.annotations.destructiveHint === false));
  assert.deepEqual((await client.listPrompts()).prompts.map(p => p.name), ['calendar']);
  assert.deepEqual((await client.listResources()).resources.map(r => r.uri).sort(), ['guide://calendar', 'schema://calendar']);
});

test('create_item makes a draft; impossible dates and times are refused', async () => {
  const { call } = await connect();
  const seq = (await call('overview', {})).body.max_seq;
  const base = { title: 'Driving test', summary: 'Practical driving exam', type: 'commitment', tags: ['acme corp'], based_on_seq: seq };
  for (const at_date of ['0261-01-05', '2027-02-30', '27-02-01']) {
    const r = await call('create_item', { ...base, schedule: { kind: 'event', at_date } });
    assert.ok(r.error && /real calendar date|yyyy-mm-dd/.test(r.text), at_date);
  }
  assert.match((await call('create_item', { ...base, schedule: { kind: 'event', at_date: '2027-02-18', at_time: '24:00' } })).text, /HH:MM/);
  const ok = await call('create_item', { ...base, schedule: { kind: 'event', at_date: '2027-02-18', at_time: '09:30' } });
  assert.equal(ok.body.created.draft, true);
  assert.deepEqual(ok.body.created.tags, ['Acme Corp']);
  const same = await call('upsert_tag', { label: 'Acme Corp', summary: 'Work', based_on_seq: ok.body.max_seq });
  assert.equal(same.body.saved, false);
});

test('an unknown argument is an error, a move of one date and own alerts work, answers are short', async () => {
  const { call } = await connect();
  const base = { summary: 's', type: 'commitment', based_on_seq: 0 };
  let r = await call('create_item', { ...base, title: 'A', type: 'todo', deadline: '2027-01-01' }); assert.ok(r.error); assert.match(r.text, /deadline/);
  r = await call('create_item', { ...base, title: 'A', schedule: { kind: 'due', at_date: '2027-01-01', time: '10:00' } }); assert.ok(r.error); assert.match(r.text, /time/);
  const seq = (await call('overview', {})).body.max_seq;
  r = await call('create_item', { ...base, title: 'Weekly', based_on_seq: seq, schedule: { kind: 'event', at_date: '2027-01-04', at_time: '10:00' }, recurrence: { unit: 'week' }, alerts: [1440] });
  assert.ok(r.text.length < 600, r.text.length); assert.deepEqual(r.body.created.alerts, [1440]);
  const id = r.body.created.id;
  r = await call('set_occurrence', { item_id: id, on_date: '2027-01-11', move_to: '2027-01-13', based_on_seq: r.body.max_seq });
  assert.deepEqual((await call('agenda', { from: '2027-01-10', to: '2027-01-16' })).body.items.map(i => [i.date, i.series_date]), [['2027-01-13', '2027-01-11']]);
  r = await call('create_item', { ...base, title: 'weekly', based_on_seq: r.body.max_seq, schedule: { kind: 'event', at_date: '2027-01-04' } });
  assert.equal(r.body.possible_duplicate_of[0].id, id);
  r = await call('update_item', { id, notes: 'x', based_on_seq: 99999 }); assert.match(r.text, /never given out/);
});

test('a series that goes on as a new item is no duplicate; a new step can say its place', async () => {
  const { call } = await connect();
  const base = { summary: 's', type: 'commitment' }, seqNow = async () => (await call('overview', {})).body.max_seq;
  const add = async x => (await call('create_item', { ...base, ...x, based_on_seq: await seqNow() })).body;
  const old = (await add({ title: 'Evening shift', schedule: { kind: 'event', at_date: '2027-01-01', at_time: '21:00' }, recurrence: { unit: 'week' } })).created.id;
  await call('update_item', { id: old, recurrence: { unit: 'week', until_date: '2027-01-31' }, based_on_seq: await seqNow() });
  const next = await add({ title: 'Evening shift', schedule: { kind: 'event', at_date: '2027-02-05', at_time: '20:00' }, recurrence: { unit: 'week' } });
  assert.equal(next.possible_duplicate_of, undefined);
  const a = (await add({ title: 'Letter to the office', schedule: { kind: 'aim', at_date: '2027-03-01' } })).created.id;
  const b = (await add({ title: 'Visit an advisor', schedule: { kind: 'aim' }, chain_with: a })).created.id;
  const c = (await add({ title: 'Hand in the form', schedule: { kind: 'due', at_date: '2027-03-20' }, chain_with: a, chain_after: a })).created.id;
  assert.deepEqual((await call('get', { items: [a] })).body.results[0].chain.steps.map(x => x.id ?? Number(String(x).match(/#(\d+)/)[1])), [a, c, b]);
});

test('the README lists exactly the tools the server has', async () => {
  const fs = await import('node:fs');
  const { client } = await connect();
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const listed = [...readme.matchAll(/^\| `(\w+)` \| (read|write) \|/gm)].map(m => `${m[1]}:${m[2]}`);
  const tools = (await client.listTools()).tools.map(t => `${t.name}:${t.annotations.readOnlyHint ? 'read' : 'write'}`);
  assert.deepEqual(listed.sort(), tools.sort());
});
