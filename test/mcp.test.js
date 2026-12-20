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

test('the README lists exactly the tools the server has', async () => {
  const fs = await import('node:fs');
  const { client } = await connect();
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const listed = [...readme.matchAll(/^\| `(\w+)` \| (read|write) \|/gm)].map(m => `${m[1]}:${m[2]}`);
  const tools = (await client.listTools()).tools.map(t => `${t.name}:${t.annotations.readOnlyHint ? 'read' : 'write'}`);
  assert.deepEqual(listed.sort(), tools.sort());
});
