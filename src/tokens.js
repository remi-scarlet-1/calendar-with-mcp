// MCP bearer tokens: shared by the CLI (src/token.js) and the Settings page (/api/tokens, behind your login).
// Only the SHA-256 is stored; a new token is returned once and never again.
import crypto from 'node:crypto';
import { DbError } from './db.js';

export const hashToken = token => crypto.createHash('sha256').update(token).digest('hex');

export function listTokens(store) {
  return store.all('SELECT id, name, created_at, revoked_at, last_used_at FROM tokens ORDER BY revoked_at IS NOT NULL, id DESC');
}

export function createToken(store, name) {
  name = String(name ?? '').trim();
  if (!name || name.length > 40) throw new DbError('give the token a name of 1 to 40 characters, e.g. the agent that uses it');
  if (store.get('SELECT 1 AS x FROM tokens WHERE name = ?', name)) throw new DbError(`there is already a token named “${name}” (revoked ones keep their name): pick another`);
  const token = crypto.randomBytes(32).toString('base64url');
  const id = Number(store.run('INSERT INTO tokens(name, sha256) VALUES (?, ?)', name, hashToken(token)).lastInsertRowid);
  return { id, name, token };
}

// the active token with this secret (null if none), its use noted at most once a minute; all hashes are compared in
// constant time, with no early exit
export function checkToken(store, token) {
  const got = Buffer.from(hashToken(token), 'hex');
  let hit = null;
  for (const t of store.all('SELECT id, sha256 FROM tokens WHERE revoked_at IS NULL'))
    if (crypto.timingSafeEqual(got, Buffer.from(t.sha256, 'hex'))) hit = t.id;
  if (hit != null) store.run(`UPDATE tokens SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id = ? AND (last_used_at IS NULL OR last_used_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minute'))`, hit);
  return hit;
}

// by id (the page) or name (the CLI); revoking takes effect on the next request
export function revokeToken(store, { id, name }) {
  const r = id != null
    ? store.run("UPDATE tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND revoked_at IS NULL", Number(id))
    : store.run("UPDATE tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE name = ? AND revoked_at IS NULL", name);
  if (!r.changes) throw new DbError('no active token like that: it may be revoked already');
  return { ok: true };
}
