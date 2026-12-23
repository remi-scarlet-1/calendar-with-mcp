// The two HTTP listeners, built here so tests can start them on a free port (src/server.js starts them for real):
//   createApp: web UI + JSON API for the user. It has no login of its own: put an authenticating proxy in front.
//   createMcp: /mcp only, for agents, authenticated here with a bearer token (no login in front of it).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { apiRoutes, send } from './api.js';
import { handleMcp } from './mcp.js';
import { checkToken } from './tokens.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '[::1]', '::1'];
export const isLoopback = host => LOOPBACK_NAMES.includes(host) || /^127\./.test(host);

async function readBody(req, limit = 1 << 20) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error('body too large'), { status: 413 }); chunks.push(c); }
  if (!n) return undefined;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('invalid JSON'), { status: 400 }); }
}

// slow or stalled clients are cut off instead of holding a connection open for minutes
function limits(server) {
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  return server;
}

function parse(req) {
  try { return new URL(req.url, 'http://local'); } catch { throw Object.assign(new Error('bad address'), { status: 400 }); }
}
function fail(res, e) {
  if (!e.status) console.error(e);
  if (!res.headersSent) send(res, e.status ?? 500, { error: e.status ? e.message : 'internal error' });
}

// The Host header a browser sent, checked against the names this app answers to. Bound to a loopback address
// (the default), only loopback names pass: a web page whose own domain was re-pointed at 127.0.0.1 (DNS rebinding)
// is refused. ALLOWED_HOSTS adds names (the proxy's public one). Bound to all interfaces without ALLOWED_HOSTS,
// any name passes: the authenticating proxy in front decides.
export function hostAllowed(hostHeader, { bind = config.host, allowed = config.allowedHosts } = {}) {
  let name;
  try { name = new URL(`http://${hostHeader ?? ''}`).hostname.toLowerCase(); } catch { return false; }
  if (!name) return false;
  if (isLoopback(name) || allowed.includes(name)) return true;
  return !isLoopback(bind) && !allowed.length;
}

export function createApp(store, domain) {
  const api = apiRoutes(store, domain);
  return limits(http.createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('content-security-policy', CSP);
    res.setHeader('cross-origin-resource-policy', 'same-origin');
    res.setHeader('cross-origin-opener-policy', 'same-origin');
    try {
      const url = parse(req);
      if (url.pathname === '/healthz') return send(res, 200, { ok: true, max_seq: store.maxSeq() });
      if (!hostAllowed(req.headers.host)) return send(res, 421, { error: 'unknown host name: add it to ALLOWED_HOSTS' });
      if (url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && !(req.headers['content-type'] ?? '').startsWith('application/json'))
          return send(res, 415, { error: 'send application/json' }); // also blocks cross-site form posts
        // a write must come from this app's own pages (browsers say where a request comes from)
        if (req.method !== 'GET' && !['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site']))
          return send(res, 403, { error: 'cross-site request refused' });
        return await api(req, res, url, req.method === 'GET' ? undefined : (await readBody(req)) ?? {});
      }
      let file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
      if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC, 'index.html');
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    } catch (e) { fail(res, e); }
  }));
}

function authorized(store, req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
  return !!m && checkToken(store, m[1]) != null;
}

export function createMcp(store, domain) {
  return limits(http.createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    try {
      const url = parse(req);
      if (url.pathname === '/healthz') return send(res, 200, { ok: true });
      if (url.pathname !== '/mcp') return send(res, 404, { error: 'not found' });
      // the token is checked before the body is read or anything else is done with the request
      if (!authorized(store, req)) { res.setHeader('www-authenticate', 'Bearer'); return send(res, 401, { error: 'invalid or missing bearer token' }); }
      if (req.method !== 'POST') return send(res, 405, { error: 'stateless server: POST only' });
      await handleMcp(req, res, store, domain, await readBody(req, 4 << 20));
    } catch (e) { fail(res, e); }
  }));
}
