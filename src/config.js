// All configuration comes from environment variables (Docker-friendly). Defaults suit local development.
import path from 'node:path';

const dataDir = path.resolve(process.env.DATA_DIR ?? './data');
export const config = {
  dataDir,
  dbFile: process.env.DB_FILE ?? path.join(dataDir, 'life.db'),
  backupDir: process.env.BACKUP_DIR ?? path.join(dataDir, 'backups'),
  backupKeep: Number(process.env.BACKUP_KEEP ?? 30),
  host: process.env.HOST ?? '127.0.0.1',          // 0.0.0.0 in the container
  appPort: Number(process.env.APP_PORT ?? 3000),  // web UI + JSON API (put it behind your login)
  mcpPort: Number(process.env.MCP_PORT ?? 3001),  // MCP endpoint /mcp (bearer token)
  tz: process.env.HOME_TZ ?? 'UTC',               // the home time zone: 'today' and every time shown (IANA name, e.g. America/New_York)
  // who runs this server, as the push services of Apple, Google etc. ask for it (mailto: or https:); a neutral placeholder unless you set one
  pushContact: process.env.PUSH_CONTACT || 'mailto:calendar@example.com',
  // set to 1 to confirm that only an authenticating proxy reaches the web UI; required to bind it to a non-loopback address
  behindAuthProxy: process.env.BEHIND_AUTH_PROXY === '1',
  // extra host names the web UI answers to (comma-separated, e.g. the proxy's public name); loopback names always pass
  allowedHosts: (process.env.ALLOWED_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
};
try { new Intl.DateTimeFormat('en', { timeZone: config.tz }); } catch { throw new Error(`HOME_TZ: unknown time zone "${config.tz}"`); }
