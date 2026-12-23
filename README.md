# Calendar

**Deadlines and to-dos that your AI agents keep up to date, and you review.**

A self-hosted calendar for deadlines, appointments and to-dos that AI agents can read and update over [MCP](https://modelcontextprotocol.io). It is meant for one person who wants an assistant (Claude Code, Claude Desktop or any MCP client) to keep track of things for them, without letting it change anything unseen: every agent write is marked, and waits in a Review tab until you accept or revert it.

![Schedule: commitments grouped by week, two chains drawn as lines, an agent's draft awaiting review, and one item open in the details pane](docs/screenshots/schedule.png)

**Contents:** [Features](#features) · [Model](#the-model-in-brief) · [Quick start](#quick-start) · [Configuration](#configuration) · [MCP](#mcp) · [Deployment](#deployment) · [Security](#security) · [Data and backups](#data-backups-and-restore)

## Features

- **Schedule:** everything with a date, grouped by week, with repeats and multi-step chains. Dates others set (deadlines, events, results) and dates you set yourself (aims) look different.
- **Chains with open ends:** add the later steps of a process before you know their dates. When the step before one is closed, it comes up and asks for a date, or for who you are waiting on. A process that is called off can be dropped, and opened again, as a whole.
- **To-dos:** your own list, in the order you drag them into. Give one a date and it moves to the Schedule.
- **Waiting on:** who has the ball, since when, and when to follow up. On that day the item stands under Follow up.
- **Repeats:** daily, Monday to Friday, weekly, monthly or yearly; move, skip or tick off a single date, or change the series from a day on.
- **Review:** accept or revert each agent write, or a single changed line; items an agent creates stay drafts until you accept them.
- **History and Undo:** a change log of every write, by you, an agent or the system; your last actions can be taken back (Ctrl+Z, or Undo in the message). What is typed and not saved yet survives a reload.
- **Search:** typo-tolerant, across items, contacts, tags and a glossary of abbreviations.
- **MCP server:** typed write tools, a conflict guard and a read-only SQL tool.
- **Phone:** a layout of its own, upright and on its side; add it to the home screen and it runs full screen like an app.
- **Alerts (optional):** a morning summary and a reminder before items with a time, on any device where you turn them on; each item can have its own instead.
- **Small:** one Node process and one SQLite file, no build step, two npm dependencies (the MCP SDK and zod).

![Todo: open to-dos with tags in their own order, finished ones below, one open in the details pane](docs/screenshots/todo.png)

## The model in brief

- **Scheduled items** (`commitment` in the data) have a date: a deadline (`due`), an `event` or a `result` set by someone else, or an `aim` you set yourself. Only they are on the Schedule.
- **To-dos** are loose and never have a date; they sit in a list you order by dragging. Either can be turned into the other in the web app; an agent can only give a to-do a date.
- **Chains** link scheduled items that are steps of one process (application, then interview, then result). Dated steps are in date order; a step without a date is allowed only here, after a dated one.
- **Waits** record that an open item depends on someone else, with a follow-up day.
- Items are closed (`done`, `dropped`). Deleting one for good, with its history, is possible only in the web app, after two confirmations; agents cannot delete anything.
- **Agent writes** are saved at once but marked as an agent's. If you changed the same record after the agent last read it, the write is refused and the agent gets your changes back.

The schema is in [db/schema.sql](db/schema.sql); [docs/schema.md](docs/schema.md) explains it and maps the front-end code.

## Quick start

Requires Node.js 24 or newer (`node:sqlite` is built in).

```sh
npm install
npm run dev
```

The web UI is at http://127.0.0.1:3000 and the MCP endpoint at http://127.0.0.1:3001/mcp. An empty database is created in `data/life.db` on first start. There is no default token: create one in the web app under **Settings → New token**, or with `npm run token -- create <name>`.

## Configuration

All settings are environment variables.

| Variable | Default | Meaning |
|---|---|---|
| `HOME_TZ` | `UTC` | Your time zone (IANA name). Decides "today" and the time zone every time is shown in. |
| `HOST` | `127.0.0.1` | Address both listeners bind to. The Docker image sets `0.0.0.0`. |
| `BEHIND_AUTH_PROXY` | (unset) | Set to `1` to confirm that only an authenticating proxy can reach port 3000. Required when `HOST` is not a loopback address: without it the server refuses to start. |
| `APP_PORT` | `3000` | Web UI and JSON API. |
| `MCP_PORT` | `3001` | MCP endpoint (`/mcp`). |
| `ALLOWED_HOSTS` | (empty) | Comma-separated host names the web UI answers to, besides loopback names. See [Security](#security). |
| `DATA_DIR` | `./data` | Folder for the database and backups. The Docker image sets `/data`. Files the server creates are readable by its own user only. |
| `DB_FILE` | `$DATA_DIR/life.db` | The SQLite database. |
| `BACKUP_DIR` | `$DATA_DIR/backups` | Where daily backups go. |
| `BACKUP_KEEP` | `30` | How many daily backups to keep. |
| `PUSH_CONTACT` | a placeholder | `mailto:` or `https:` address the push services of Apple, Google etc. may use to reach whoever runs this server. Sent with each alert. |

## MCP

- Endpoint: `POST /mcp` on `MCP_PORT` (Streamable HTTP, stateless, JSON responses).
- Auth: `Authorization: Bearer <token>` on every request.
- Tokens: 256-bit random, shown once, stored only as a SHA-256 hash. Create, list and revoke them in **Settings**, or from the command line:

  ```sh
  npm run token -- create <name>
  npm run token -- list
  npm run token -- revoke <name>
  ```

  A revoked token is refused from its next request on.
- Connecting Claude Code (Settings shows this line with your own address):

  ```sh
  claude mcp add --transport http calendar https://calendar.example.com/mcp --header "Authorization: Bearer <token>"
  ```

On connect, agents receive a guide (also available as the resource `guide://calendar` and the prompt `calendar`) telling them to call `overview` first and how to use the tools. The full schema is the resource `schema://calendar`.

Tools (a test checks this table against the code):

| Tool | Kind | What it does |
|---|---|---|
| `overview` | read | Start here: today, overdue and upcoming commitments, chain steps that need a date, open to-dos, waits, items awaiting review, tags. |
| `search` | read | Typo-tolerant search over items, contacts, tags and the glossary. |
| `get` | read | Full details of items, contacts, tags or glossary terms. |
| `agenda` | read | Dated items in a date range, repeats expanded. |
| `todos` | read | The to-do list in your order. |
| `changes` | read | The change log after a given sequence number. |
| `query` | read | One read-only `SELECT`: at most 500 rows and 1 MB, stopped after 3 s, no access to the `tokens` and `push_*` tables. |
| `create_item` | write | Create one item (a draft until you accept it). |
| `update_item` | write | Change fields, state, schedule, repeat or tags of one item, or turn a to-do into a scheduled item. |
| `set_wait` | write | Start or change waiting on a contact. |
| `end_wait` | write | Stop waiting. |
| `set_occurrence` | write | Mark one date of a repeating item done or dropped, or move it. |
| `chain_item` | write | Put a commitment into a chain, move it, or take it out. |
| `rename_chain` | write | Name a chain. |
| `upsert_contact` | write | Create or update a contact. |
| `upsert_tag` | write | Create, rename or archive a tag. |
| `upsert_glossary` | write | Create or update a glossary term. |

Every response includes `max_seq`. Passing it back as `since_seq` adds the changes you made since then; write tools take it as `based_on_seq` for the conflict guard.

## Deployment

The image runs as the unprivileged `node` user, keeps its data in the `/data` volume and has a health check. [deploy/compose.example.yml](deploy/compose.example.yml) is a starting point; it publishes no ports and sets `BEHIND_AUTH_PROXY=1`, which you should only do once the proxy below is in place.

Put a reverse proxy in front with TLS, on one host name:

1. Everything goes to port 3000, **behind a login** (forward auth such as oauth2-proxy, Authelia or Authentik, or a VPN).
2. The path `/mcp` goes to port 3001 **without** that login (agents cannot complete it; the app checks their token). Give this route priority over the first, and a rate limit.

Then open the web app, create a token under **Settings**, and add it to your agent.

### Alerts

Turn them on per device under **Settings**. On an iPhone or iPad this works only in the app added to the home screen (iOS 16.4 or newer). The site must use https, and the server must be able to reach the push services: `web.push.apple.com`, `fcm.googleapis.com`, `updates.push.services.mozilla.com` or `*.notify.windows.com`. Messages are encrypted for your device; the push service sees when one is sent, not what it says. Nothing is sent until a device is added.

There are two kinds. The **morning summary** is one message a day (08:00 unless you change it): what is on that day and the next, and how much is overdue, to follow up or without a date. **Item alerts** come before one item: 1 hour before if it has a time, or up to six of your own choice, set in its details, which show the day and time each one comes. An item's alerts do not change the summary.

### Updating

If the image is built from a clone of this repository, one command updates it:

```sh
deploy/update.sh
```

It pulls the newest commit, builds it while the old version keeps running, stops the app, writes a snapshot of the database to `BACKUP_DIR/before-update-<time>.db` (the newest 10 are kept) and starts the new version. If the build fails, or the new version does not answer within a minute, the old version comes back with its data as it was. The comment at the top of the script covers its settings.

To do it by hand instead, back up the database, pull, and run `docker compose up -d --build`.

## Security

Threat model:

- **Port 3000 (web UI and JSON API) has no login of its own.** Whoever reaches it can read everything and create MCP tokens. Never expose it without an authenticating proxy in front. The server refuses to bind it to a non-loopback address unless `BEHIND_AUTH_PROXY=1` confirms a proxy is in front. Writes to `/api` must be JSON and are refused when the browser marks them as cross-site. When bound to loopback (the default), requests whose `Host` is not a loopback name are refused, which stops DNS-rebinding attacks from web pages you visit; `ALLOWED_HOSTS` adds names. Pages are served with a strict Content Security Policy (scripts only from the app itself, no framing).
- **Port 3001 serves only `/mcp`** and checks the bearer token before reading the request body. Tokens are compared by hash in constant time.
- **A token holder is treated as untrusted**, since a leaked token or a prompt-injected agent are both realistic. Agents can only use the typed tools, which never delete anything; their writes stay pending until you review them. The `query` tool runs in a separate process on a read-only connection with an SQLite authorizer that allows only reads, denies the `tokens` and `push_*` tables, `PRAGMA`, `ATTACH` and extension loading, and caps rows, size, run time and concurrency.
- TLS, rate limiting and request logging are the reverse proxy's job.

Please report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## Data, backups and restore

A version that changes the database's shape upgrades it on its first start, in one step: it first writes `BACKUP_DIR/before-schema-<n>.db`, and if anything fails the database stays as it was.

Everything lives in one SQLite file (`DB_FILE`). Once a day the server writes a consistent snapshot with `VACUUM INTO` to `BACKUP_DIR/life-YYYY-MM-DD.db` and keeps the newest `BACKUP_KEEP`. Backups contain token hashes, not tokens. An item you deleted for good is still in the backups made before. Copy the backup folder off the machine as well.

To restore: stop the server, delete `life.db-wal` and `life.db-shm` if present, copy a backup over `life.db`, and start the server again.

## Development

```sh
npm test        # node --test: database rules, API, MCP tools, HTTP security checks
npm run dev     # restarts on file changes
```

`scripts/demo-data.js` fills a fresh, throwaway instance with made-up data, for trying the app or taking screenshots (see the comment at its top).

The front end is plain ES modules in `public/`, with no framework or bundler. Server code is in `src/`: `http.js` (the two listeners), `api.js` (web API), `mcp.js` (MCP tools and the agent guide), `db.js` (the store, change log, review and the read-only query), `domain.js` (reads), `writes.js` (writes shared by the API and MCP), `migrate.js` (upgrades an older database), `push.js` (alerts).

## License

MIT, see [LICENSE](LICENSE).

No warranty: this software is provided as is, and you run it at your own risk. The authors are not liable for any damage or data loss it may cause; the LICENSE has the exact terms.
