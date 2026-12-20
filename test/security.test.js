// The HTTP listeners as an attacker meets them, and the read-only query's limits.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/db.js';
import { Domain } from '../src/domain.js';
import { createApp, createMcp, hostAllowed } from '../src/http.js';
import { createToken } from '../src/tokens.js';
import { apiRoutes } from '../src/api.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-test-'));
const store = new Store(path.join(dir, 'test.db'));
const domain = new Domain(store);
const { token } = createToken(store, 'test');
const servers = [];
async function listen(server) {
  servers.push(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}`;
}
const app = await listen(createApp(store, domain));
const mcp = await listen(createMcp(store, domain));
after(() => { for (const s of servers) s.close(); store.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const mcpInit = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
const mcpPost = (headers, body = JSON.stringify(mcpInit)) => fetch(`${mcp}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body });

test('MCP: every method needs the token, checked before the body is parsed', async () => {
  for (const method of ['GET', 'POST', 'DELETE', 'PUT', 'OPTIONS']) {
    const r = await fetch(`${mcp}/mcp`, { method, body: method === 'POST' || method === 'PUT' ? '{not json' : undefined });
    assert.equal(r.status, 401, method);
  }
  assert.equal((await mcpPost({ authorization: 'Bearer wrong' }, '{not json')).status, 401);
  assert.equal((await mcpPost({ authorization: `Bearer ${token}` })).status, 200);
  assert.equal((await fetch(`${mcp}/api/state`)).status, 404);          // nothing of the web API on this port
  assert.equal((await fetch(`${mcp}/mcp`, { headers: { authorization: `Bearer ${token}` } })).status, 405);
});

test('web: a write from another site, or not JSON, is refused', async () => {
  const post = headers => fetch(`${app}/api/tokens`, { method: 'POST', headers, body: JSON.stringify({ name: 'x' + Math.random() }) });
  assert.equal((await post({ 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post({ 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post({ 'content-type': 'application/json', 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await post({ 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' })).status, 200);
});

test('web: a host name other than loopback is refused when bound to loopback (DNS rebinding)', async () => {
  assert.equal(hostAllowed('localhost:3000', { bind: '127.0.0.1', allowed: [] }), true);
  assert.equal(hostAllowed('[::1]:3000', { bind: '127.0.0.1', allowed: [] }), true);
  assert.equal(hostAllowed('evil.example:3000', { bind: '127.0.0.1', allowed: [] }), false);
  assert.equal(hostAllowed('cal.example', { bind: '127.0.0.1', allowed: ['cal.example'] }), true);
  assert.equal(hostAllowed('cal.example', { bind: '0.0.0.0', allowed: [] }), true);             // the proxy decides
  assert.equal(hostAllowed('evil.example', { bind: '0.0.0.0', allowed: ['cal.example'] }), false);
  assert.equal(hostAllowed(undefined, { bind: '0.0.0.0', allowed: [] }), false);
  // the live server (bound to 127.0.0.1): fetch can't fake Host, so use node:http
  const http = await import('node:http');
  const status = await new Promise((resolve, reject) => http.get(`${app}/api/state`, { headers: { host: 'evil.example' } }, r => { r.resume(); resolve(r.statusCode); }).on('error', reject));
  assert.equal(status, 421);
  assert.equal((await fetch(`${app}/api/state`)).status, 200);
});

test('web: security headers, and no file outside public/', async () => {
  const r = await fetch(`${app}/`);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/); assert.match(csp, /frame-ancestors 'none'/); assert.match(csp, /object-src 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin');
  for (const p of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/src/config.js', '/css/../../package.json']) {
    const body = await (await fetch(app + p)).text();
    assert.ok(body.startsWith('<!doctype html>'), p);   // the app's page, never the file
  }
});

test('web: the home-screen manifest and icons are served with their types', async () => {
  const m = await fetch(`${app}/manifest.webmanifest`);
  assert.equal(m.headers.get('content-type'), 'application/manifest+json');
  const manifest = await m.json();
  assert.equal(manifest.display, 'standalone');
  for (const src of [...manifest.icons.map(i => i.src), '/icons/icon-180.png']) {
    const r = await fetch(app + src);
    assert.equal(r.status, 200, src);
    assert.equal(r.headers.get('content-type'), 'image/png', src);
    assert.deepEqual([...new Uint8Array(await r.arrayBuffer()).slice(1, 4)], [80, 78, 71], src);   // 'PNG', not index.html
  }
  const html = await (await fetch(app)).text();
  for (const ref of ['/manifest.webmanifest', '/icons/icon-180.png', '/css/mobile.css']) assert.ok(html.includes(ref), ref);
});

test('web: an unknown reference table is refused, also one named like an object property', async () => {
  const api = apiRoutes(store, domain);
  for (const table of ['constructor', '__proto__', 'toString', 'tokens']) {
    const res = { writeHead(code) { this.code = code; }, end(s) { this.body = JSON.parse(s); } };
    await api({ method: 'POST' }, res, new URL(`/api/ref/${table}`, 'http://x'), { name: 'x' });
    assert.equal(res.code, 400, table); assert.match(res.body.error, /unknown table/);
  }
});

test('query: no tokens, no server details, and the result size is capped', async () => {
  for (const sql of ['SELECT * FROM tokens', 'WITH t AS (SELECT sha256 FROM tokens) SELECT * FROM t', 'SELECT * FROM pragma_database_list',
    "SELECT * FROM pragma_table_info('tokens')", "SELECT load_extension('x')", "ATTACH 'x.db' AS x", 'PRAGMA user_version'])
    await assert.rejects(store.readQueryIsolated(sql), /prohibited|not authorized/, sql);
  await assert.rejects(store.readQueryIsolated('SELECT zeroblob(50000000) AS b'), /larger than/);
  assert.equal((await store.readQueryIsolated('SELECT count(*) AS n FROM items')).rows[0].n, 0);
});

test('query: at most four run at once', async () => {
  const slow = 'WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r) SELECT count(*) FROM r';
  const runs = Array.from({ length: 5 }, () => store.readQueryIsolated(slow, 500, 1500).catch(e => e.message));
  const msgs = await Promise.all(runs);
  assert.equal(msgs.filter(m => /already running/.test(m)).length, 1);
});

test('search: a huge query is cut short instead of blocking the server', () => {
  const t = Date.now();
  domain.search('word '.repeat(200000));
  assert.ok(Date.now() - t < 2000);
});

test('the server refuses a public address without BEHIND_AUTH_PROXY, and keeps its files private', async () => {
  const { spawn } = await import('node:child_process');
  const server = new URL('../src/server.js', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
  const run = env => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-run-'));
    const p = spawn(process.execPath, [server], { env: { ...process.env, DATA_DIR: data, APP_PORT: '0', MCP_PORT: '0', ...env } });
    let out = '';
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
    return { p, data, out: () => out };
  };
  const refused = run({ HOST: '0.0.0.0' });
  const code = await new Promise(r => refused.p.on('exit', r));
  assert.equal(code, 1); assert.match(refused.out(), /BEHIND_AUTH_PROXY=1/);

  const ok = run({ HOST: '127.0.0.1' });
  await new Promise((resolve, reject) => { ok.p.stdout.on('data', () => { if (/MCP on/.test(ok.out())) resolve(); }); ok.p.on('exit', () => reject(new Error(ok.out()))); });
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(ok.data, 'life.db')).mode & 0o077, 0);
    for (const f of fs.readdirSync(path.join(ok.data, 'backups'))) assert.equal(fs.statSync(path.join(ok.data, 'backups', f)).mode & 0o077, 0);
  }
  ok.p.kill(); await new Promise(r => ok.p.on('exit', r));
  for (const d of [refused.data, ok.data]) fs.rmSync(d, { recursive: true, force: true });
});
