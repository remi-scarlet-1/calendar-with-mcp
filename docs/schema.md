# Calendar: schema and code map

Schema version 2 (`PRAGMA user_version`); the only definition is `db/schema.sql`. Node 24 with built-in `node:sqlite`, no build step.
Run with `npm run dev` (= `node --watch src/server.js`): web UI and JSON API on port 3000, MCP on port 3001. Tests: `npm test`.
Times: `HOME_TZ` (an IANA zone, default UTC) is the home time zone: "today" and every time shown; each schedule keeps the zone its source states in `tz`.
A schema change bumps `SCHEMA_VERSION` in `src/db.js`; `src/migrate.js` upgrades an older file on start: a backup first, then in one transaction the old tables are set aside, `schema.sql` is run and the rows are copied over and checked.

## Diagram

```mermaid
erDiagram
  items ||--o| todos : "to-do data"
  items ||--o| schedules : "date and kind"
  schedules ||--o| recurrences : repeats
  recurrences ||--o{ occurrences : "single dates"
  schedules ||--o{ alerts : "its own"
  items ||--o{ waits : "waiting on"
  contacts ||--o{ waits : who
  contacts |o--o{ contacts : "person in org"
  chains |o--o{ schedules : "steps, in order"
  items ||--o{ item_tags : has
  tags ||--o{ item_tags : label
  tags |o--o{ glossary : topic
  saves ||--|{ changes : "one write"
  items |o--o{ changes : "history (cascade)"
  saves ||--o| reviewed : "accepted"
  items {
    int id PK
    text title
    text summary
    text type "commitment | todo"
    text state "open | done | dropped"
    text notes
    int draft
  }
  todos {
    int item_id PK,FK
    int position
  }
  schedules {
    int item_id PK,FK
    text kind "aim | due | event | result"
    text at_date "empty: a later chain step"
    text at_time
    text end_date
    text end_time
    text tz
    text certainty "fixed | window"
    int chain_id FK "the chain it is a step of"
    real chain_pos "its place there"
    int own_alerts "1: its own, in alerts"
  }
  chains {
    int id PK "never reused"
    text name "optional, max 80; empty = main tag"
  }
  alerts {
    int item_id PK,FK
    int minutes_before PK
  }
  recurrences {
    int item_id PK,FK
    text unit "day | weekday | week | month | year"
    int every
    text until_date
  }
  occurrences {
    int item_id PK,FK
    text on_date PK
    text state "open | done | dropped"
    text moved_date
    text moved_time
  }
  contacts {
    int id PK
    text kind "person | org"
    text name
    text summary
    int org_id FK
  }
  waits {
    int id PK
    int item_id FK
    int contact_id FK
    text since
    text follow_up_on
    text ended_on
    text note
  }
  tags {
    text label PK "case-insensitive"
    text summary
    text color
    int position "server-kept"
    int archived
  }
  item_tags {
    int item_id PK,FK
    text tag PK,FK
  }
  glossary {
    text term PK
    text meaning
    text tag FK
  }
  saves {
    int id PK
    text at
    text actor "web | agent | system"
    int is_revert "Undo, Revert, Reject"
  }
  changes {
    int seq PK
    int save_id FK
    text tbl "known tables only"
    text row_key
    int item_id FK
    text op "insert | update | delete"
    text before
    text after
  }
  reviewed {
    int save_id PK
    text at
  }
  tokens {
    int id PK
    text name
    text sha256
    text created_at
    text revoked_at
    text last_used_at
  }
```

## Tables

**Core: the things to keep track of**
- `items`: every responsibility. `type`:
  - **commitment** ("Scheduled" in the app): exactly one `schedules` row, no `todos` row.
  - **todo**: loose and untimed: exactly one `todos` row, never a `schedules` row. It can be turned into a commitment (by the user or an agent), and back by the user only.
  - The view `rule_violations` lists whatever breaks these and the chain rules; every save checks it before it commits, so rows can be written in any order within a save.
  - Only the web app can delete an item (`items_no_delete`); its history goes with it and one line with its title stays in `changes`.
  - `state` is open / done / dropped. "Missed" is never stored: it is shown when an item is open and its date has passed.
  - When an item was closed is read from the change log.
  - `notes` holds what is true now; outcomes go here too.
  - `draft` = 1 for an item an agent created that the user has not accepted yet.
- `todos`: `position` is the user's manual order (drag in Todo).
- `schedules`:
  - `kind` is due / event / result (set by someone else) or aim (a day the user set).
  - `at_date` is empty only for a chain step whose date is not known yet; it then has no time, end or repeat.
  - Dates and times are stored as the source states them, in `tz`, and shown in the home time zone.
  - `certainty`: **fixed** is exactly that day; **window** is one unknown day between `at_date` and `end_date`, shown as "one day, 4–8 Jan".
  - An end time before the start, without an end date, is stored as the next day (up to 12 hours).
  - `own_alerts` = 1: the item's own alerts are the rows of `alerts` (minutes before; none = silent) instead of the general setting.
- `recurrences`: every N day(s) / weekday(s) (Monday to Friday) / week(s) / month(s) / year(s), until an optional date. A series that changes from a day on ends there, and a new item goes on (`splitSeries`).
- `occurrences`: a single date of a repeating item that was marked (done / dropped) or moved (`moved_date`, `moved_time`; `on_date` stays its date in the series). A repeating item's dates are generated; only those get a row.

**Waiting on people**
- `contacts`: a person or an org. A person may belong to an org (`org_id`), but an org cannot be inside another org.
- `waits`:
  - An item waits while it has an open wait (`ended_on` empty); at most one open wait per item, and only open items can wait.
  - Each wait needs who (`contact_id`), `since` (filled in automatically) and `follow_up_on`.
  - Ended waits stay as history ("Earlier waits").

**Grouping**
- `tags`:
  - The `label` is the identifier, compared case-insensitively. Renaming cascades to `item_tags` and `glossary`.
  - `position` is set only by dragging in Tags & contacts; the server renumbers 1..n.
  - `archived` hides a tag from pickers.
- `item_tags`: which item has which tags (many per item).
- `chains`: commitments that follow each other in one process (application -> result -> interview).
  - A step is a commitment whose `schedules.chain_id` points at the chain, so to-dos can never be steps. An item is in at most one chain.
  - The order is `schedules.chain_pos`. Dated steps are kept in date order; undated ones follow a dated one, and move with it when its date changes. A chain cannot branch.
  - `item_view.is_next`: an open undated step with every earlier step closed. Without an open wait it needs a date (`needs_date` in the API). Never stored.
  - `name` is optional. Without one the app calls it "<main tag> chain". The main tag is the first coloured tag, in tag order, that every step carries, else the coloured tag most steps carry. The chain's colour is always the main tag's.
  - Rules `chains_prune_*`: when one dated step is left, it is taken out too and the empty chain deleted, in the same save. A single undated step keeps its chain.
- `glossary`: abbreviations and jargon ("DMV", "VAT"). Search and agents use it; its optional `tag` is the topic.

**History and review (written automatically, never by hand)**
- `saves`: one row per write. `actor` is **web** (the web page), **agent** (MCP tools) or **system** (upgrades and setup). A save that changed nothing is not kept.
- `changes`: one row per row touched, with before/after as JSON.
  - Written by triggers and append-only.
  - `item_id` cascades, so a rejected draft takes its history with it.
  - `seq` is never reused. The `change_log` view joins changes with their save (`at`, `actor`).
- `reviewed`:
  - One row per agent save the user accepted, with when. Each save is accepted on its own, in any order; a row is never changed or removed. Only agent saves can be accepted.
  - Accepting a save also accepts the drafts it created.
  - The `pending_reviews` view lists agent changes whose save is not accepted yet.
  - The Review tab hides saves whose changes were all undone (reverted, or the draft was rejected).
- `tokens`: MCP bearer tokens, stored as SHA-256 hashes only.
- `push_settings`, `push_devices`, `push_sent`: alerts: this server's key pair and the times, the devices, and what was sent (so nothing is sent twice).
- Agents can never read these four tables, and they are not in the change log.

## Rules that matter for the front end
- **Writes go through the JSON API** (`src/api.js`), one save per request:
  - `/api/items` (with `chain` to add a step), `/api/items/:id`, `/api/items/:id/delete` (`title` must match)
  - `/api/items/:id` (PATCH) with `seen`: the values as they were on screen. If they were changed meanwhile nothing is saved: 400 with `theirs` (texts) or `stale` (dates, type)
  - `/api/items` with `steps`: later steps without a date, in the same save; `/api/items/:id/split`: a series goes on differently from a day on
  - `/api/undo` (`saves`: the `x-save` header of the answers to take back)
  - `/api/occurrences`, `/api/waits`, `/api/waits/end`, `/api/chains` (`item_id` with `with_id`, `chain_id`, `after_id` or `leave`), `/api/chains/:id` (`name`), `/api/chains/:id/drop` and `/reopen` (`from`: a step; it and all after it)
  - `/api/todos/order`, `/api/tags/order`
  - `/api/ref/:table` (tags, contacts, glossary; `original` = the row's key, `delete: true`; answers `key`, the row's key after the write, and refuses to delete a row still in use)
  - `/api/reviews`, `/api/reviews/ok` (`save_id`: one save or a list, from the Review tab; `item_id`: the pending saves of one item, from its details pane), `/api/reviews/revert` (`seqs` or `save_id`; `drafts`: items to reject whole; `only`: just these fields)
  - `/api/drafts/accept`, `/api/drafts/reject`
  - `/api/push`, `/api/push/settings`, `/api/push/devices`, `/api/push/devices/:id/delete`, `/api/push/test`
- **Reads:** `/api/version` changes with every write and each new day (the app looks every few seconds and catches up). `/api/state` returns everything the lists need: items with their schedule, todo and wait data, tags, contacts and pending agent changes. `/api/items/:id` returns the details pane data: its chain (name and steps in order), past waits, recent changes and next dates. `/api/contacts/:id`: a contact with who waits on them, earlier waits, its people (an organisation) and its changes. `/api/changes`: `since` (newer, oldest first) or `before` (older, newest first: Changes pages back with it), with `limit`, `actor`, `item`.
- **Agents (MCP, `src/mcp.js`)** use typed tools only; no raw SQL writes. On connect they get the guide `INSTRUCTIONS` (also resource `guide://calendar` and prompt `calendar`); keep it in step with the tools. Reads are annotated read-only; dates are checked (real days, 2000 to 2100). Chains: `chain_item` (join, move, leave; `chain_with` on `create_item`) and `rename_chain`. The read-only `query` tool takes a single SELECT.

## Front-end layout (`public/`)
- **JS** is plain ES modules with no framework:
  - `main.js`: wiring, row clicks, keys: J / K, N, T, S (status menu), D (done), Ctrl+Z
  - `core.js`: state `S`, `api()`, `load()`
  - `ui.js`: shared pieces: the list table (`listTable`), row cells, icons, pills, menus, drag to reorder, the "↑ Top" pill, form rows of the pane
  - `pane.js`: the details pane shell; it shows an item (`editor.js`) or a tag, contact or glossary term (`refs.js`, selected as `tag:Tax`, `contact:3`, `term:DMV`)
  - `history.js`: the change log in words: changes grouped by what they are about (an item, tag, contact, term, chain, or an order), as lines like "State Open → Done" and "Tags +Tax −Work"; used by Review, Changes and the pane (its purple agent box and Recent changes)
  - `filters.js`: the bar above each list (filter menus, filter field, the tab's own buttons) and the filter predicates
  - `columns.js`: the column sets of every list; WHAT and a second shared column (tags or changes) that you resize
  - `status.js`: status menu
  - `dialog.js`: dialogs and confirmations
  - `wait.js`: wait dialog
  - `steps.js`: undated chain steps: below which row they are listed, and the dialog that asks when one is once its turn comes
  - `then.js`: the later steps typed while creating an item
  - `item-alerts.js`: an item's own alerts
  - `datefield.js`: date fields that read dd/mm/yyyy, "5 Jan", "Friday", "+3"
  - `chains.js`: the chain lines on Schedule
  - `alerts.js` + `/sw.js`: alerts on this device; the service worker only shows them, it caches nothing
  - `mobile.js`: phone only: pulling the list down
  - `views/agenda.js`: Schedule
  - `views/todos.js`: Todo
  - `views/review.js`: Review: one row per thing an agent changed, pending changes in words, Accept / Revert (all, per row, per line), day groups, A / R keys
  - `views/changes.js`: Changes: all history, newest first, in day groups, one row per write per thing; loads older pages as you scroll; filters by who, what, tags, words, or one thing ("All changes" in the pane)
  - `views/manage.js`: Tags & contacts: Tags (drag order, item counts, archive pill), Contacts (organisations with their people, open waits), Glossary; each row opens in the pane
  - `views/search.js`: Search
  - `views/settings.js` + `tokens.js`: Settings: agent (MCP) tokens: create (shown once, with ready-to-paste setup), list, revoke; the MCP address. API `/api/tokens` on the web port only (behind your login); `src/tokens.js` is shared with the CLI `src/token.js`. Writes to `/api/*` are refused when the browser says they come from another site (`Sec-Fetch-Site`). `tokens.last_used_at` notes an agent's latest call (at most once a minute).
- **CSS** in layers:
  - `tokens.css`: the only place for colours, sizes and timings
  - `base.css`
  - `components.css`
  - `layout.css`
  - `views.css`
  - `mobile.css`: phones, upright and on their side (a phone on its side counts as a phone, however wide it is)
- **Grey scale** (dark values in `tokens.css`):
  - `surface-0` backdrop
  - `surface-1` panels and rows
  - `surface-2` raised cards and hover
  - `surface-3` chips and buttons
  - `surface-4` hover or selected on those
  - Inputs ("well") sit one level darker than their container.
  - Text has three tones: text, muted, faint.
- **Design principles:**
  - Compact and functional; no wasted space or wide margins.
  - Consistent, reused components instead of one-off styling.
  - No inner borders or glows.
  - Keyboard focus is one soft grey ring.
  - Desktop first; on phones, rows become cards.
