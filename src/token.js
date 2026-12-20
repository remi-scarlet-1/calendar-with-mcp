// Manage MCP bearer tokens from the command line (the web app's Settings page does the same). Only the SHA-256 is
// stored; the token is printed once.
//   npm run token -- create <name>   |   npm run token -- list   |   npm run token -- revoke <name>
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { Store } from './db.js';
import { createToken, listTokens, revokeToken } from './tokens.js';

const [cmd, name] = process.argv.slice(2);
process.umask(0o077);   // as the server: a database it creates is readable by this user only
fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
const s = new Store(config.dbFile);

try {
  if (cmd === 'create' && name) {
    const { token } = createToken(s, name);
    console.log(`token "${name}" created. Store it now, it is not shown again:\n\n${token}\n\nAgent connector header:  Authorization: Bearer ${token}`);
  } else if (cmd === 'list') {
    console.table(listTokens(s));
  } else if (cmd === 'revoke' && name) {
    revokeToken(s, { name });
    console.log(`revoked "${name}"`);
  } else {
    console.log('usage: npm run token -- create <name> | list | revoke <name>   (or use Settings in the web app)');
    process.exit(1);
  }
} catch (e) { console.error(e.message); process.exit(1); }
