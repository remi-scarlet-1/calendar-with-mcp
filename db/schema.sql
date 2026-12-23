-- Calendar database schema, version 2 (PRAGMA user_version). The ONLY definition of the data's shape.
-- Model: everything the user is responsible for is an ITEM of one of two types, kept strictly apart:
--   COMMITMENT: belongs on the Schedule and has exactly one SCHEDULE row. Others set it (a deadline, a mandatory event,
--               a result the user receives) or the user set the day themselves (kind aim). It has a date, except as a
--               later step of a chain, whose date may not be known yet.
--   TODO:       something the user wants to do, loose and untimed. Never has a date; it has a place in their own
--               ordered list and exactly one TODOS row. It can be turned into a commitment, not the other way round.
-- STATE is one vocabulary: open | done | dropped, for a whole item (items.state) or for one date of a repeating
-- item (occurrences.state: done | dropped). WAITING is not a state: an item is waiting while it has an open WAIT
-- (on whom, since when, when to chase them). "Missed" is never stored: the app derives it from an open item whose date
-- has passed. Nor is "needs a date": it is an open undated step whose earlier steps are all closed (item_view.is_next).
-- How something turned out (exam passed, application accepted) goes in notes. A schedule MAY repeat (RECURRENCE);
-- per-date state of a series is an OCCURRENCE. Commitments that follow each other are steps of one CHAIN.
-- Items are closed, not deleted. The exceptions are the user's alone: rejecting an agent's draft, and deleting an item
-- for good. Both take the item's history with them.
-- Every write is one SAVE (who, when); triggers record each row it touched in CHANGES (before / after). The save
-- comes from app_tx(), a function only the server registers, so a write from anywhere else fails instead of
-- skipping the log. This is the only history: there is no hand-written log.
-- Rules about the finished state of a write (every item has the row its type needs) are the view RULE_VIOLATIONS:
-- the server checks it before each commit, so a write may pass through states that would break them.
PRAGMA foreign_keys = ON;

-- ── Tags. An item has any number. ──
-- e.g. Health, Car, Taxes, Work. The label IS the tag: renaming it carries
-- through to every item and glossary term that uses it (ON UPDATE CASCADE). Case does not make a different tag.
CREATE TABLE tags (
  label    TEXT PRIMARY KEY COLLATE NOCASE CHECK (length(trim(label)) > 0 AND label = trim(label)),
  summary  TEXT CHECK (summary IS NULL OR length(summary) BETWEEN 1 AND 200),   -- one line: what this tag means
  color    TEXT CHECK (color IS NULL OR (length(color) = 7 AND color GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]')),
  position INTEGER NOT NULL,                    -- order in menus and lists; set only by the server (new = last; drag to reorder)
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1))   -- hidden from pickers, kept on old items
) STRICT;

CREATE TABLE item_tags (
  item_id INTEGER NOT NULL REFERENCES items(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  tag     TEXT NOT NULL COLLATE NOCASE REFERENCES tags(label) ON UPDATE CASCADE ON DELETE RESTRICT,
  PRIMARY KEY (item_id, tag)
) STRICT;
CREATE INDEX item_tags_tag ON item_tags(tag);

-- ── Who the user waits on: people and organisations (a landlord, a tax office, a doctor's practice) ──
-- Used by waits only. What an item belongs to (an organisation, a job) is a tag.
CREATE TABLE contacts (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,   -- numeric, never reused; always shown with the name
  kind    TEXT NOT NULL CHECK (kind IN ('person','org')),
  name    TEXT NOT NULL CHECK (length(trim(name)) > 0),
  summary TEXT CHECK (summary IS NULL OR length(summary) BETWEEN 1 AND 200),   -- who they are to the user
  org_id  INTEGER REFERENCES contacts(id) ON UPDATE CASCADE ON DELETE RESTRICT,   -- a person's organisation
  CHECK (org_id IS NULL OR (kind = 'person' AND org_id <> id))
) STRICT;

-- ── Every responsibility, dated or not ──
-- notes = what is true now (edited in place); the change log keeps every earlier version.
CREATE TABLE items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,   -- numeric, never reused; always shown with the title, e.g. "#24 Dentist appointment"
  title         TEXT NOT NULL CHECK (length(trim(title)) > 0),
  summary       TEXT CHECK (summary IS NULL OR length(summary) BETWEEN 1 AND 200),   -- one line in every list/search hit; required for MCP writes
  type          TEXT NOT NULL CHECK (type IN ('commitment','todo')),   -- a todo can become a commitment; the server swaps its row
  state         TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','done','dropped')),
  notes         TEXT,
  draft         INTEGER NOT NULL DEFAULT (app_actor() = 'agent') CHECK (draft IN (0,1))   -- 1 = added by an agent, not yet accepted by the user
) STRICT;
CREATE INDEX items_state ON items(state);

-- ── Waiting on someone: the item is waiting while it has an open wait (ended_on empty). Past waits stay as history. ──
CREATE TABLE waits (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id      INTEGER NOT NULL REFERENCES items(id) ON UPDATE CASCADE ON DELETE CASCADE,
  contact_id   INTEGER NOT NULL REFERENCES contacts(id) ON UPDATE CASCADE ON DELETE RESTRICT,   -- on whom
  since        TEXT NOT NULL DEFAULT (app_today()) CHECK (date(since) IS since),                 -- the ball is with them since
  follow_up_on TEXT NOT NULL CHECK (date(follow_up_on) IS follow_up_on AND follow_up_on >= since), -- chase them on this day
  ended_on     TEXT CHECK (ended_on IS NULL OR (date(ended_on) IS ended_on AND ended_on >= since)), -- they answered / it no longer matters
  note         TEXT
) STRICT;
CREATE UNIQUE INDEX waits_one_open ON waits(item_id) WHERE ended_on IS NULL;   -- at most one open wait per item
CREATE INDEX waits_item ON waits(item_id, since);

-- ── A to-do's own data (exactly one row per todo item, kept by the server) ──
CREATE TABLE todos (
  item_id  INTEGER PRIMARY KEY REFERENCES items(id) ON UPDATE CASCADE ON DELETE CASCADE,
  position INTEGER NOT NULL                                                    -- the user's own order (1 = top)
) STRICT;

-- ── Chains: commitments that follow each other in one process (application -> result -> interview) ──
-- A chain is its steps (schedules.chain_id), in the order of schedules.chain_pos; it has no order or colour of its own.
-- name is optional: without one the app names the chain after its steps' main tag (and always colours it so).
-- A chain left with a single dated step is dissolved by the rules below; a single undated step keeps its chain.
CREATE TABLE chains (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,   -- numeric, never reused
  name TEXT CHECK (name IS NULL OR (length(name) BETWEEN 1 AND 80 AND name = trim(name)))
) STRICT;

-- ── When a commitment is, and its place in a chain (exactly one row per commitment) ──
-- at_date is empty only for a chain step whose date is not known yet; such steps follow a dated one (the server sees to
-- it when chaining; only deleting that dated step can leave one in front). Its turn comes when every earlier step is closed:
-- it then needs a date or a wait (item_view.is_next, without an open wait).
CREATE TABLE schedules (
  item_id  INTEGER PRIMARY KEY REFERENCES items(id) ON UPDATE CASCADE ON DELETE CASCADE,
  kind     TEXT NOT NULL CHECK (kind IN ('aim','due','event','result')),   -- the user's own target day / deliver by / attend / arrives
  at_date  TEXT CHECK (date(at_date) IS at_date),
  at_time  TEXT CHECK (at_time IS NULL OR time(at_time) IS at_time || ':00'),   -- NULL = all day
  end_date TEXT CHECK (end_date IS NULL OR (date(end_date) IS end_date AND end_date >= at_date)),
  end_time TEXT CHECK (end_time IS NULL OR time(end_time) IS end_time || ':00'),
  tz       TEXT NOT NULL DEFAULT (app_home_tz()) CHECK (length(tz) BETWEEN 1 AND 64),   -- IANA zone the source states the time in; default the home zone (HOME_TZ)
  -- fixed: it takes the whole range (one date = a range of one day); window: it is on ONE day in the range, not known yet
  certainty TEXT NOT NULL DEFAULT 'fixed' CHECK (certainty IN ('fixed','window')),
  chain_id  INTEGER REFERENCES chains(id) ON UPDATE CASCADE ON DELETE RESTRICT,   -- the chain this commitment is a step of
  own_alerts INTEGER NOT NULL DEFAULT 0 CHECK (own_alerts IN (0,1)),   -- 0: alerts as set for all items (push_settings); 1: just its rows in alerts (none = silent)
  chain_pos REAL,                             -- its place in the chain (only the order counts); the server keeps dated steps in date order
  CHECK ((chain_id IS NULL) = (chain_pos IS NULL)),
  CHECK (at_date IS NOT NULL OR (chain_id IS NOT NULL AND at_time IS NULL AND end_date IS NULL AND end_time IS NULL AND certainty = 'fixed')),
  CHECK (certainty = 'fixed' OR (end_date IS NOT NULL AND end_date > at_date)),
  CHECK (end_time IS NULL OR at_time IS NOT NULL),
  CHECK (end_time IS NULL OR end_date IS NOT NULL OR end_time > at_time)
) STRICT;
CREATE INDEX schedules_chain ON schedules(chain_id, chain_pos) WHERE chain_id IS NOT NULL;

-- ── Repetition of a schedule (0..1). The schedule's date is the first occurrence. ──
CREATE TABLE recurrences (
  item_id    INTEGER PRIMARY KEY REFERENCES schedules(item_id) ON UPDATE CASCADE ON DELETE CASCADE,
  unit       TEXT NOT NULL CHECK (unit IN ('day','weekday','week','month','year')),   -- weekday: Monday to Friday
  every      INTEGER NOT NULL DEFAULT 1 CHECK (every > 0),       -- every 2 weeks = (week, 2)
  until_date TEXT CHECK (until_date IS NULL OR date(until_date) IS until_date)
) STRICT;

-- ── An item's own alerts, instead of the general one (schedules.own_alerts = 1). ──
-- Minutes before it starts; an all-day item starts at midnight, so 900 = 09:00 the day before and -540 = 09:00 on the day.
CREATE TABLE alerts (
  item_id        INTEGER NOT NULL REFERENCES schedules(item_id) ON UPDATE CASCADE ON DELETE CASCADE,
  minutes_before INTEGER NOT NULL CHECK (minutes_before BETWEEN -1439 AND 40320),   -- up to 4 weeks
  PRIMARY KEY (item_id, minutes_before)
) STRICT;

-- ── Single dates of a series that were closed or moved. No row = open, on its date (a past date left open shows as missed). ──
CREATE TABLE occurrences (
  item_id INTEGER NOT NULL REFERENCES recurrences(item_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  on_date TEXT NOT NULL CHECK (date(on_date) IS on_date),                  -- its date in the series
  state   TEXT NOT NULL CHECK (state IN ('open','done','dropped')),
  moved_date TEXT CHECK (date(moved_date) IS moved_date),                  -- this one takes place on another day ...
  moved_time TEXT CHECK (moved_time IS NULL OR time(moved_time) IS moved_time || ':00'),   -- ... or at another time (NULL = the series' time)
  CHECK (moved_date IS NOT NULL OR (moved_time IS NULL AND state <> 'open')),
  PRIMARY KEY (item_id, on_date)
) STRICT;

-- ── Abbreviations and alternative names, used by search (e.g. DMV = Department of Motor Vehicles) ──
CREATE TABLE glossary (
  term     TEXT PRIMARY KEY COLLATE NOCASE CHECK (length(trim(term)) > 0),
  meaning  TEXT NOT NULL CHECK (length(trim(meaning)) > 0),
  tag      TEXT COLLATE NOCASE REFERENCES tags(label) ON UPDATE CASCADE ON DELETE RESTRICT   -- the topic it belongs to
) STRICT;

-- ── History. One SAVE per write (one press of Save, one agent tool call); its CHANGES are filled only by triggers. ──
CREATE TABLE saves (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  actor TEXT NOT NULL CHECK (actor IN ('web','agent','system')),
  is_revert INTEGER NOT NULL DEFAULT 0 CHECK (is_revert IN (0,1) AND (is_revert = 0 OR actor = 'web'))   -- 1: the user took changes back (Revert, Reject, Undo)
) STRICT;
CREATE TRIGGER saves_no_update BEFORE UPDATE ON saves BEGIN SELECT RAISE(ABORT,'saves are history'); END;

CREATE TABLE changes (
  seq     INTEGER PRIMARY KEY AUTOINCREMENT,   -- order of events; agents pass it back as based_on_seq / since_seq
  save_id INTEGER NOT NULL REFERENCES saves(id) ON DELETE RESTRICT,
  tbl     TEXT NOT NULL CHECK (tbl IN ('tags','contacts','glossary','items','item_tags','todos','waits','schedules','recurrences','alerts','occurrences','chains')),
  row_key TEXT NOT NULL,                       -- the row's key; several columns joined with "|", e.g. "6|Health" (one log for tables with different keys)
  item_id INTEGER REFERENCES items(id) ON UPDATE CASCADE ON DELETE CASCADE,   -- the item it concerns (NULL for tags/contacts/glossary); a deleted item takes its history with it
  op      TEXT NOT NULL CHECK (op IN ('insert','update','delete')),
  before  TEXT,                                -- JSON of the old row (NULL for insert)
  after   TEXT                                 -- JSON of the new row (NULL for delete)
) STRICT;
CREATE INDEX changes_item ON changes(item_id, seq);
CREATE INDEX changes_save ON changes(save_id);
CREATE INDEX changes_row ON changes(tbl, row_key);
CREATE TRIGGER changes_no_update BEFORE UPDATE ON changes BEGIN SELECT RAISE(ABORT,'changes are append-only'); END;
-- the only deletion: the cascade from a deleted item, which is already gone when this runs
CREATE TRIGGER changes_no_delete BEFORE DELETE ON changes WHEN OLD.item_id IS NULL OR EXISTS (SELECT 1 FROM items WHERE id = OLD.item_id)
BEGIN SELECT RAISE(ABORT,'changes are append-only'); END;

CREATE VIEW change_log AS
SELECT c.seq, c.save_id, s.at, s.actor, s.is_revert, c.tbl, c.row_key, c.item_id, c.op, c.before, c.after
FROM changes c JOIN saves s ON s.id = c.save_id;

-- ── Review of agent writes: each agent save is new to the user until they accept it (a row here) or undo it. ──
-- Accepting one save says nothing about the others: they can accept them in any order, from the Review tab or an
-- item's details pane. Accepting a save also accepts the drafts it created. A revert is simply their own save.
CREATE TABLE reviewed (
  save_id INTEGER PRIMARY KEY REFERENCES saves(id),
  at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))   -- when the user accepted it
) STRICT;
CREATE TRIGGER reviewed_agent_only BEFORE INSERT ON reviewed WHEN (SELECT actor FROM saves WHERE id = NEW.save_id) IS NOT 'agent'
BEGIN SELECT RAISE(ABORT,'only agent saves are reviewed'); END;
CREATE TRIGGER reviewed_no_update BEFORE UPDATE ON reviewed BEGIN SELECT RAISE(ABORT,'an accepted save stays accepted'); END;
CREATE TRIGGER reviewed_no_delete BEFORE DELETE ON reviewed BEGIN SELECT RAISE(ABORT,'an accepted save stays accepted'); END;
CREATE VIEW pending_reviews AS
SELECT l.* FROM change_log l WHERE l.actor = 'agent' AND NOT EXISTS (SELECT 1 FROM reviewed r WHERE r.save_id = l.save_id);

-- ── MCP bearer tokens (not logged; managed by the server CLI) ──
CREATE TABLE tokens (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  sha256     TEXT NOT NULL UNIQUE CHECK (length(sha256) = 64),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at TEXT,
  last_used_at TEXT                                 -- an agent's latest call with it, to the minute
) STRICT;

-- ── Alerts on the user's devices (Web Push). Not logged, and like the tokens never readable by agents. ──
CREATE TABLE push_settings (
  id          INTEGER PRIMARY KEY CHECK (id = 1),   -- one row
  public_key  TEXT NOT NULL,                        -- this server's VAPID key pair (base64url), made on first use
  private_key TEXT NOT NULL,
  digest_time TEXT DEFAULT '08:00' CHECK (digest_time IS NULL OR time(digest_time) IS digest_time || ':00'),   -- the day's summary, home time; NULL = off
  lead_min    INTEGER DEFAULT 60 CHECK (lead_min IS NULL OR lead_min BETWEEN 0 AND 1440)                       -- minutes before an item with a time; NULL = off
) STRICT;
CREATE TABLE push_devices (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint   TEXT NOT NULL UNIQUE,                  -- the push service's address for this device
  p256dh     TEXT NOT NULL,                         -- the device's keys: only it can read what is sent
  auth       TEXT NOT NULL,
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE TABLE push_sent (                            -- what was sent already, so a restart never repeats an alert
  key TEXT PRIMARY KEY,                             -- "digest:2027-01-14", "item:12:2027-01-14T15:00"
  at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

-- ── Rules spanning rows/tables ──
CREATE TRIGGER items_no_delete BEFORE DELETE ON items WHEN OLD.draft = 0 AND app_actor() IS NOT 'web'
BEGIN SELECT RAISE(ABORT, 'only the user can delete an item, in the web app: set state to dropped instead'); END;

-- Drafts: everything an agent adds starts as a draft; only the user accepts (draft = 0) or rejects (deletes) it.
CREATE TRIGGER items_agent_draft BEFORE INSERT ON items WHEN app_actor() = 'agent' AND NEW.draft = 0
BEGIN SELECT RAISE(ABORT, 'items added by an agent are drafts: leave draft out or set it to 1'); END;
CREATE TRIGGER items_agent_summary_ins BEFORE INSERT ON items WHEN app_actor() = 'agent' AND NEW.summary IS NULL
BEGIN SELECT RAISE(ABORT, 'summary (one line) is required for items added by an agent'); END;
CREATE TRIGGER items_agent_summary_upd BEFORE UPDATE OF summary ON items WHEN app_actor() = 'agent' AND NEW.summary IS NULL
BEGIN SELECT RAISE(ABORT, 'an agent may not clear an item summary'); END;
CREATE TRIGGER items_agent_no_accept BEFORE UPDATE OF draft ON items WHEN app_actor() = 'agent' AND OLD.draft = 1 AND NEW.draft = 0
BEGIN SELECT RAISE(ABORT, 'only the user can accept a draft'); END;
CREATE TRIGGER items_agent_no_delete BEFORE DELETE ON items WHEN app_actor() = 'agent'
BEGIN SELECT RAISE(ABORT, 'only the user can reject a draft'); END;
CREATE TRIGGER items_type_agent BEFORE UPDATE OF type ON items WHEN app_actor() = 'agent' AND OLD.type = 'commitment' AND NEW.type = 'todo'
BEGIN SELECT RAISE(ABORT, 'a commitment cannot become a to-do'); END;

CREATE TRIGGER waits_only_open_items BEFORE INSERT ON waits
  WHEN (SELECT state FROM items WHERE id = NEW.item_id) <> 'open'
BEGIN SELECT RAISE(ABORT, 'only an open item can wait on someone'); END;
-- closing an item ends its open wait on the same day
CREATE TRIGGER items_close_ends_wait AFTER UPDATE OF state ON items WHEN NEW.state IN ('done','dropped')
BEGIN UPDATE waits SET ended_on = max(since, app_today()) WHERE item_id = NEW.id AND ended_on IS NULL; END;

-- a person's org_id must point to an organisation; an organisation with members stays one
CREATE TRIGGER contacts_org_ins BEFORE INSERT ON contacts
  WHEN NEW.org_id IS NOT NULL AND (SELECT kind FROM contacts WHERE id = NEW.org_id) IS NOT 'org'
BEGIN SELECT RAISE(ABORT, 'org_id must point to an organisation (kind org)'); END;
CREATE TRIGGER contacts_org_upd BEFORE UPDATE OF org_id ON contacts
  WHEN NEW.org_id IS NOT NULL AND (SELECT kind FROM contacts WHERE id = NEW.org_id) IS NOT 'org'
BEGIN SELECT RAISE(ABORT, 'org_id must point to an organisation (kind org)'); END;
CREATE TRIGGER contacts_org_kind BEFORE UPDATE OF kind ON contacts
  WHEN OLD.kind = 'org' AND NEW.kind <> 'org' AND EXISTS (SELECT 1 FROM contacts WHERE org_id = OLD.id)
BEGIN SELECT RAISE(ABORT, 'people belong to this organisation: it cannot become a person'); END;

-- A step leaving its chain (moved, taken out, or deleted): a chain with one dated step left is no chain, so that step is
-- taken out too and the empty chain deleted (both logged under the same save). A single undated step needs its chain.
CREATE TRIGGER chains_prune_upd AFTER UPDATE OF chain_id ON schedules WHEN OLD.chain_id IS NOT NULL AND OLD.chain_id IS NOT NEW.chain_id
BEGIN
  UPDATE schedules SET chain_id = NULL, chain_pos = NULL WHERE chain_id = OLD.chain_id AND at_date IS NOT NULL
    AND (SELECT count(*) FROM schedules WHERE chain_id = OLD.chain_id) < 2;
  DELETE FROM chains WHERE id = OLD.chain_id AND NOT EXISTS (SELECT 1 FROM schedules WHERE chain_id = OLD.chain_id);
END;
CREATE TRIGGER chains_prune_del AFTER DELETE ON schedules WHEN OLD.chain_id IS NOT NULL
BEGIN
  UPDATE schedules SET chain_id = NULL, chain_pos = NULL WHERE chain_id = OLD.chain_id AND at_date IS NOT NULL
    AND (SELECT count(*) FROM schedules WHERE chain_id = OLD.chain_id) < 2;
  DELETE FROM chains WHERE id = OLD.chain_id AND NOT EXISTS (SELECT 1 FROM schedules WHERE chain_id = OLD.chain_id);
END;

-- The last step left was undated and now has its date: it no longer needs a chain.
CREATE TRIGGER chains_prune_dated AFTER UPDATE OF at_date ON schedules
  WHEN NEW.chain_id IS NOT NULL AND OLD.at_date IS NULL AND NEW.at_date IS NOT NULL
   AND (SELECT count(*) FROM schedules WHERE chain_id = NEW.chain_id) < 2
BEGIN UPDATE schedules SET chain_id = NULL, chain_pos = NULL WHERE item_id = NEW.item_id; END;

-- series_dates(item): every date of a series up to a bound, used to validate occurrences.
-- (date(start, '+k*every unit', 'floor') from the start: the 31st becomes the last day of a shorter month and does not drift.)
CREATE TRIGGER occurrences_on_series BEFORE INSERT ON occurrences
BEGIN SELECT RAISE(ABORT, 'on_date is not a date of this series') WHERE NOT EXISTS (
  SELECT 1 FROM recurrences r JOIN schedules sc USING (item_id) WHERE r.item_id = NEW.item_id AND r.unit = 'weekday'
    AND NEW.on_date >= sc.at_date AND strftime('%w', NEW.on_date) NOT IN ('0', '6') AND (r.until_date IS NULL OR NEW.on_date <= r.until_date))
 AND NOT EXISTS (
  WITH RECURSIVE s(k, d) AS (
    SELECT 0, sc.at_date FROM schedules sc JOIN recurrences r USING (item_id) WHERE sc.item_id = NEW.item_id AND r.unit <> 'weekday'
    UNION ALL
    SELECT k + 1, date((SELECT at_date FROM schedules WHERE item_id = NEW.item_id),
                       '+' || ((k + 1) * r.every * (CASE r.unit WHEN 'week' THEN 7 ELSE 1 END)) || ' ' ||
                       (CASE r.unit WHEN 'week' THEN 'day' ELSE r.unit END) || 's', 'floor')
    FROM s, recurrences r WHERE r.item_id = NEW.item_id AND s.d < NEW.on_date AND k < 5000)
  SELECT 1 FROM s, recurrences r WHERE r.item_id = NEW.item_id AND s.d = NEW.on_date
    AND (r.until_date IS NULL OR NEW.on_date <= r.until_date)); END;
CREATE TRIGGER occurrences_no_move BEFORE UPDATE OF item_id, on_date ON occurrences
BEGIN SELECT RAISE(ABORT, 'delete and re-insert an occurrence instead of moving it'); END;

-- Moving a series' start or rhythm must not orphan recorded occurrences.
CREATE TRIGGER series_keep_occurrences_s AFTER UPDATE OF at_date ON schedules
  WHEN NEW.at_date IS NOT OLD.at_date AND EXISTS (SELECT 1 FROM occurrences WHERE item_id = NEW.item_id)
BEGIN SELECT RAISE(ABORT, 'this series has recorded occurrences: delete them before moving its start'); END;
CREATE TRIGGER series_keep_occurrences_r AFTER UPDATE OF unit, every ON recurrences
  WHEN (NEW.unit <> OLD.unit OR NEW.every <> OLD.every) AND EXISTS (SELECT 1 FROM occurrences WHERE item_id = NEW.item_id)
BEGIN SELECT RAISE(ABORT, 'this series has recorded occurrences: delete them before changing its rhythm'); END;

-- What a finished write must look like (checked by the server before each commit; always empty).
CREATE VIEW rule_violations AS
SELECT i.id AS item_id, 'a commitment always has a date, or is a step of a chain' AS problem FROM items i
 WHERE i.type = 'commitment' AND NOT EXISTS (SELECT 1 FROM schedules s WHERE s.item_id = i.id)
UNION ALL SELECT i.id, 'a todo has no date: turn it into a scheduled item if it gets one' FROM items i JOIN schedules s ON s.item_id = i.id WHERE i.type = 'todo'
UNION ALL SELECT i.id, 'a todo has a place in the to-do list' FROM items i
 WHERE i.type = 'todo' AND NOT EXISTS (SELECT 1 FROM todos t WHERE t.item_id = i.id)
UNION ALL SELECT i.id, 'only a todo has a place in the to-do list' FROM items i JOIN todos t ON t.item_id = i.id WHERE i.type = 'commitment'
UNION ALL SELECT s.item_id, 'only an item with alerts of its own has a list of them' FROM schedules s WHERE s.own_alerts = 0 AND EXISTS (SELECT 1 FROM alerts a WHERE a.item_id = s.item_id)
UNION ALL SELECT r.item_id, 'a repeat needs a date' FROM recurrences r JOIN schedules s ON s.item_id = r.item_id WHERE s.at_date IS NULL;

-- ── Derived view (never stored) ──
CREATE VIEW item_view AS
SELECT i.*, t.position,
       w.id AS wait_id, w.contact_id AS wait_contact_id, c.name AS wait_contact, w.since AS wait_since, w.follow_up_on AS wait_follow_up_on, w.note AS wait_note,
       s.kind, s.at_date, s.at_time, s.end_date, s.end_time, s.tz, s.certainty, s.chain_id, s.chain_pos, s.own_alerts,
       r.unit, r.every, r.until_date,
       -- an undated step whose turn it is: open, and every earlier step closed
       (s.item_id IS NOT NULL AND s.at_date IS NULL AND i.state = 'open' AND NOT EXISTS (
         SELECT 1 FROM schedules p JOIN items pi ON pi.id = p.item_id
          WHERE p.chain_id = s.chain_id AND pi.state = 'open' AND p.item_id <> s.item_id
            AND (p.chain_pos < s.chain_pos OR (p.chain_pos = s.chain_pos AND p.item_id < s.item_id)))) AS is_next,
       (SELECT max(at) FROM change_log WHERE item_id = i.id) AS changed_at,
       -- when it was closed: the change log's last state change to done/dropped (not stored on the item)
       CASE WHEN i.state IN ('done','dropped') THEN (SELECT max(at) FROM change_log WHERE tbl = 'items' AND row_key = CAST(i.id AS TEXT)
         AND json_extract(after, '$.state') = i.state AND json_extract(before, '$.state') IS NOT i.state) END AS closed_at
FROM items i
LEFT JOIN todos t ON t.item_id = i.id
LEFT JOIN waits w ON w.item_id = i.id AND w.ended_on IS NULL
LEFT JOIN contacts c ON c.id = w.contact_id
LEFT JOIN schedules s ON s.item_id = i.id
LEFT JOIN recurrences r ON r.item_id = i.id;

-- Change-log triggers for every table named in changes.tbl are generated by the server from the live column lists (json_object of OLD/NEW, save = app_tx()).
-- Search is done in memory by the server (src/search.js); there is no index table.
