// One process, one SQLite file, two listeners (see src/http.js):
//   APP_PORT: web UI + JSON API for the user. No login of its own: never expose it without an authenticating proxy.
//   MCP_PORT: /mcp only, for agents, authenticated here with a bearer token (no login in front of it)
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { Store } from './db.js';
import { Domain } from './domain.js';
import { createApp, createMcp, isLoopback } from './http.js';
import { startBackups } from './backup.js';
import { startAlerts } from './push.js';

if (!isLoopback(config.host) && !config.behindAuthProxy) {
  console.error(`Refusing to start: HOST=${config.host} would expose the web UI + API (port ${config.appPort}), which has no login of its own. ` +
    'Put an authenticating reverse proxy in front of it and set BEHIND_AUTH_PROXY=1 to confirm.');
  process.exit(1);
}
process.umask(0o077);   // the database, its WAL and the backups: readable by this user only
fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
const store = new Store(config.dbFile);
const domain = new Domain(store);
const app = createApp(store, domain);
const mcp = createMcp(store, domain);

app.listen(config.appPort, config.host, () => console.log(`web UI + API on http://${config.host}:${config.appPort}`));
mcp.listen(config.mcpPort, config.host, () => console.log(`MCP on http://${config.host}:${config.mcpPort}/mcp`));
if (!isLoopback(config.host))
  console.warn(`Note: the web UI + API (port ${config.appPort}) listens on ${config.host} with no login of its own (BEHIND_AUTH_PROXY=1): ` +
    'only the authenticating proxy may reach it.');
if (!store.get('SELECT 1 AS x FROM tokens WHERE revoked_at IS NULL')) console.warn('no MCP token yet: create one in Settings or run `npm run token -- create <name>`');
startBackups(store);
startAlerts(store, domain);

const stop = () => { app.close(); mcp.close(); try { store.db.close(); } catch {} process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
