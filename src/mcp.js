// MCP tools for agents (actor = 'agent'). Stateless Streamable HTTP: one server per request.
import fs from 'node:fs';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { DbError, plainError } from './db.js';
import { today, addDays, validZone } from './dates.js';
import { config } from './config.js';
import { createItem, updateItem, setWait, endWait, setChain, renameChain, setOccurrence, saveTag, tagLabel, sameContact } from './writes.js';

const SCHEMA_SQL = fs.readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');

export const INSTRUCTIONS = `Calendar is the user's record of everything they must not let slip: deadlines, mandatory events and results that others set, days they set themselves (all on the Schedule), and their own loose to-dos. They rely on it so that nothing falls through; you help them keep it complete and current.

USE IT PROACTIVELY. Whenever the conversation touches something they have to do, attend, submit, receive or chase (a deadline, appointment, exam, application step, result, a reply they are waiting for, "I should...", "remind me...", "did I note down...?"), look it up here and record or update it with the write tools instead of only answering in text. Then tell them what you did, e.g. "Added #84 Dentist appointment (24 Feb); it waits for your OK in Review."

START: call overview at the beginning of every conversation. Keep the max_seq every response returns and always use the newest one you have: pass it as since_seq on reads and as based_on_seq on writes. Responses then carry news: what the user changed themselves since then. Respect their edits; never re-add something they reverted or rejected.

TWO KINDS OF ITEMS, kept strictly apart:
- commitment: belongs on the Schedule and has a date. schedule.kind says whose date it is and what happens then: aim = a target day the user set themselves (nobody else expects it), due = a deadline set by someone else, event = an appointment, exam or meeting, result = a result or answer expected that day. Never pass off an aim as a deadline or the other way round. If only a range is known: certainty "window", at_date..end_date.
- todo: something they want to do or check, loose and untimed. No date; it sits in their own ordered list. When it gets a date (theirs: aim; someone else's: due or event), turn it into a commitment: update_item with type "commitment" and a schedule. Only the user can turn it back.

CHAINS: the steps of one process (application -> documents -> interview -> result). Steps with a date are ordered by it. A later step whose date is not known yet can be added without one, after a step that has a date: e.g. "Text the tax office" (aim, 5 Jan) -> "Answer from the tax office" (result, no date) -> "Book the tax advisor" (aim, no date) -> "Tax return" (due, 31 Jul). Use create_item with chain_with and a schedule without at_date. When every earlier step is closed, an undated step is next: it then needs a date (update_item) or a wait (set_wait), and overview lists it under steps_needing_a_date. Record a whole process this way instead of keeping its later steps only in text. For an answer with no known date, use an undated result step or a window; don't invent a date.

WORKFLOWS
- "Is X tracked?" -> search. It is typo-tolerant and expands abbreviations through the glossary. Ids carry no meaning: find things by search, never guess a number. Name items as #id + title.
- Capture -> search first (no duplicates), then create_item: a title that is clear on its own ("Passport renewal appointment", not "Appointment"), a one-line summary, existing tags (overview lists them; upsert_tag only for a really new topic) and, for a commitment, its schedule.
- Finished or not happening -> update_item with state done or dropped. You cannot delete anything; only the user can, in the app. One date of a repeating item done, off, or moved to another day -> set_occurrence (never a second item).
- The ball is with someone -> set_wait (the contact from search, or create it with upsert_contact; follow_up_on = the day to chase them). They answered -> end_wait.
- Called off, with a new date to follow ("we will call you") -> state dropped (one date of a series: set_occurrence dropped), then a todo such as "New dentist appointment" with a wait on them.
- New facts -> update_item notes: what is true now (the change log keeps every earlier version). Long narrative belongs elsewhere, not here.
- What is coming, overdue or needs a date -> overview, agenda (any date range, repeats expanded), todos. History -> changes. Anything else -> query (one read-only SELECT; tables are listed in its description, full schema in resource schema://calendar).

CONVENTIONS: dates yyyy-mm-dd; times HH:MM in the zone the source states (tz: an IANA zone such as America/New_York; default the home zone, ${config.tz}); responses also give home time. Tags by their existing labels (case does not matter). Every new item needs a one-line summary.

REVIEW: your writes are saved at once but marked as an agent's; the user accepts or reverts each in their Review tab, and new items stay drafts until they accept them. So write when they ask or when it clearly helps, one item per call. If a write is refused because the user changed that record after your based_on_seq, read their changes in the reply, rethink, and retry with the new max_seq.`;

const sinceSeq = z.number().int().min(0).optional().describe('Your newest max_seq; the response then includes news since it.');
const tagsArg = z.array(z.string()).optional().describe('Only items carrying any of these tags (tag labels, e.g. "Health"; case does not matter).');
const KINDS = ['aim', 'due', 'event', 'result'];
const ITEM_ID = z.number().int().positive().describe('Numeric item id (from search, overview or get).');

export function compactSchema(store) {
  const tables = ['items', 'waits', 'todos', 'schedules', 'recurrences', 'occurrences', 'alerts', 'chains', 'item_tags', 'tags', 'contacts', 'glossary', 'saves', 'changes'];
  return tables.map(t => `${t}(${store.all(`PRAGMA table_info(${t})`).map(c => c.name + (c.pk ? '*' : '')).join(', ')})`).join('\n');
}

export function buildMcpServer(store, domain) {
  const server = new McpServer({ name: 'calendar', version: '0.2.0' }, { instructions: INSTRUCTIONS });

  const reply = (body, since) => {
    const out = { ...body, max_seq: store.maxSeq() };
    if (since != null) {
      const n = domain.news(since);
      if (n.user_edits.length || n.your_changes_accepted_on.length) out.news = n;
    }
    return { content: [{ type: 'text', text: JSON.stringify(out) }] };
  };
  const fail = (e, since) => {
    const body = { error: e.fresh ? `${e.fresh} ${plainError(e)}` : plainError(e), ...(e.conflicts ? { conflicting_changes: e.conflicts } : {}), max_seq: store.maxSeq() };
    if (since != null) body.news = domain.news(since);
    return { isError: true, content: [{ type: 'text', text: JSON.stringify(body) }] };
  };
  // Reads are marked read-only; writes are never destructive (nothing is deleted, the user reviews each one) and stay inside this app.
  const READS = { overview: 'Overview: start here', search: 'Search', get: 'Get details', agenda: 'Dated commitments', todos: 'To-do list', changes: 'Change log', query: 'Read-only SQL query' };
  const tool = (name, description, shape, fn) =>
    server.registerTool(name, {
      title: READS[name] ?? name.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()), description, inputSchema: z.object(shape).strict(),   // an unknown argument is an error, not silently dropped
      annotations: { readOnlyHint: name in READS, destructiveHint: false, idempotentHint: name in READS, openWorldHint: false },
    }, async args => {
      try { return reply(await fn(args), name === 'changes' ? null : args.since_seq ?? args.based_on_seq); }
      catch (e) {
        // the refusal may come from what the user did to that item meanwhile: that first, not how to do it all the same
        const id = args.id ?? args.item_id;
        if (id != null && args.based_on_seq != null && !e.conflicts && store.get("SELECT 1 AS x FROM change_log WHERE actor = 'web' AND item_id = ? AND seq > ?", id, args.based_on_seq)) e.fresh = `The user changed #${id} after your based_on_seq (see news): read that first, and do not redo what they took back.`;
        if (e instanceof DbError || e.code === 'ERR_SQLITE_ERROR') return fail(e, args.since_seq ?? args.based_on_seq);
        throw e;
      }
    });

  tool('overview',
    'Call first in every conversation. Today (home time zone), news (what the user changed themselves since since_seq, or in the last 2 days), overdue commitments, results past their date, commitments in the next 14 days, chain steps that need a date or a wait now, the open to-dos in their order, waiting items (with how long), drafts and agent changes awaiting review, and all tags with counts.',
    { since_seq: sinceSeq },
    ({ since_seq }) => domain.overview(since_seq));

  tool('search',
    'Typo-tolerant search over items (title, summary, notes, tags, id), contacts, tags and the glossary. Abbreviations are expanded via the glossary. Each hit has its id + title, a one-line summary, why it matched and its related items (id + title + summary): read those too. The user mixes German and English: if nothing fits, try the word in the other language. Search before creating anything to avoid duplicates.',
    { q: z.string().min(1).max(500), tags: tagsArg, include_closed: z.boolean().optional().describe('Also search done/dropped items.'), limit: z.number().int().min(1).max(50).optional(), since_seq: sinceSeq },
    ({ q, tags, include_closed, limit }) => {
      const no = domain.rejected(q);
      const found = domain.search(q, { tags, include_closed, limit });
      return { ...found, ...(found.hits.length ? {} : { note: 'nothing found: before you create it, try the word in the other language (German or English)' }), ...(no.length ? { rejected_or_deleted: no } : {}) };
    });

  tool('get',
    'Full details. items: fields, date (as stored and in home time), next occurrences, tags, who it waits on (and earlier waits), the chain it is a step of (all its steps in order), recent changes, review state, and nearby open items sharing tags. contacts: who they are, their organisation or members, and the items waiting on them. tags / terms: what they mean and what carries them.',
    { items: z.array(z.number().int()).max(20).optional(), contacts: z.array(z.number().int()).max(20).optional(),
      tags: z.array(z.string()).max(20).optional().describe('Tag labels.'), terms: z.array(z.string()).max(20).optional(), since_seq: sinceSeq },
    a => {
      const several = (a.items ?? []).length > 1;   // of several items the history and what is near them only in short
      const one = id => { const i = domain.getItem(id); if (i.nearby) i.nearby = i.nearby.map(x => `#${x.id} ${x.title}${x.when ? ` (${x.when})` : ''}`); if (i.recent_changes) { const on = new Set(i.pending_changes.flatMap(c => c.seqs ?? [c.seq])); i.recent_changes = i.recent_changes.filter(c => !on.has(c.seq)).slice(0, several ? 3 : 10); } return i; };
      const results = [...(a.items ?? []).map(one), ...(a.contacts ?? []).map(id => domain.getContact(id)),
        ...(a.tags ?? []).map(k => domain.getTag(k)), ...(a.terms ?? []).map(t => domain.getTerm(t))];
      if (!results.length) throw new DbError('pass at least one of items, contacts, tags, terms');
      return { results };
    });

  tool('agenda',
    'Dated items (aim / due / event / result) between from and to (default: today + 30 days), in home time (original_time gives the source\'s own time zone), repeating items expanded into concrete dates; recorded occurrences (done/dropped) are hidden unless include_closed.',
    { from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), tags: tagsArg,
      kinds: z.array(z.enum(KINDS)).optional(), include_closed: z.boolean().optional(), since_seq: sinceSeq },
    args => domain.agenda(args));

  tool('todos',
    'The user\'s own to-do list (type todo) in their order, each as id + title + summary + tags; include_closed adds done/dropped ones.',
    { tags: tagsArg, include_closed: z.boolean().optional(), since_seq: sinceSeq },
    args => domain.todos(args));

  tool('changes',
    'The change log after since_seq (or from the day since), oldest first: every insert, update and delete with what changed, who did it (web = the user, agent, system) and when. Filter by actor or item. Use it to see the history of something or what happened while you were away. If the answer is truncated, go on with its next_since_seq (not with max_seq, which would skip the rest).',
    { since_seq: z.number().int().min(0).optional().describe('Leave out when you pass since.'), since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('From this day on, e.g. for "what did I do since yesterday".'), actor: z.enum(['web', 'agent', 'system']).optional(), item_id: ITEM_ID.optional(), limit: z.number().int().min(1).max(500).optional().describe('Default 50.') },
    args => domain.changes({ limit: 50, ...args }));

  tool('query',
    `One read-only SQL SELECT (SQLite), max 500 rows, stopped after 3 s. Prefer item_view (items joined with schedule and recurrence; is_next = an undated chain step whose turn it is). Times are as stored, in schedules.tz. Tables:\n${compactSchema(store)}\nViews: item_view, change_log (changes with their save's time and actor), pending_reviews. Full schema: resource schema://calendar.`,
    { sql: z.string().min(1), since_seq: sinceSeq },
    ({ sql }) => store.readQueryIsolated(sql));

  // ── Typed write tools. Each touches one item or record; all go through the conflict guard and review. ──
  const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as yyyy-mm-dd')
    .refine(d => { const t = new Date(d + 'T00:00:00Z'); return !isNaN(t) && t.toISOString().slice(0, 10) === d && d >= '2000-01-01' && d <= '2100-12-31'; },
      'a real calendar date between 2000 and 2100, as yyyy-mm-dd');
  const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a time as HH:MM (24 h)');
  const basedOn = z.number().int().min(0).describe('Newest max_seq you have read. Refused (nothing saved) if the user changed this record after it; you then get their changes back.');
  const scheduleShape = z.object({
    kind: z.enum(KINDS).describe('aim = a target day the user set themselves; due = a deadline set by someone else; event = an appointment, exam or meeting; result = a result or answer expected that day.'),
    at_date: DATE.nullable().optional().describe('The date. Only a chain step whose date is not known yet has none: leave it out when creating it, pass null to take a date away.'), at_time: TIME.optional().describe('Leave out when no time is known.'), end_date: DATE.optional().describe('Last day of a multi-day event, or of a window.'),
    end_time: TIME.optional().describe('In the same zone as at_time: convert an arrival time stated in another zone.'), tz: z.string().refine(z => validZone(z) && (z.includes('/') || z === 'UTC'), 'an IANA time zone with its city, e.g. America/New_York, or UTC (EST and the like ignore summer time)').optional().describe(`IANA zone the source states the time in; default the home zone (${config.tz}).`),
    certainty: z.enum(['fixed', 'window']).optional().describe('window = on one not-yet-known day between at_date and end_date; default fixed.'),
  }).strict();
  const scheduleChange = scheduleShape.extend({ kind: scheduleShape.shape.kind.optional(), at_time: TIME.nullable().optional(), end_date: DATE.nullable().optional(), end_time: TIME.nullable().optional() }).strict();
  const alertsShape = z.array(z.number().int().min(-1439).max(40320)).max(6).nullable()
    .describe('Phone alerts of this item alone, in minutes before it starts, e.g. [1440, 60]; [] = none; null or left out = the user\'s general setting. An all-day item starts at midnight: 900 = 09:00 the day before, -540 = 09:00 on the day. Only when the user asks for a reminder.');
  const recurrenceShape = z.object({ unit: z.enum(['day', 'weekday', 'week', 'month', 'year']), every: z.number().int().min(1).optional(), until_date: DATE.nullable().optional().describe('Last date; null = no end.') }).strict().describe('unit weekday = every day from Monday to Friday. Monthly on the 29th to 31st means the last day of shorter months.');
  tool('create_item',
    'Create one item with everything attached in one transaction. It becomes a draft pending the user\'s review and gets a numeric id (returned). summary: one line (max 200 chars) saying what it is. Search first to avoid duplicates.',
    {
      title: z.string().min(1).describe('Understandable on its own, e.g. "Passport renewal deadline", not "Deadline".'),
      summary: z.string().min(1).max(200),
      type: z.enum(['commitment', 'todo']).describe('commitment = belongs on the Schedule: a deadline, event or result, or a day the user set themselves (kind aim); todo = something to do or check, loose and untimed.'),
      wait: z.object({ contact_id: z.number().int().positive(), follow_up_on: DATE.describe('Day to chase them.'),
        since: DATE.optional().describe('Default today.'), note: z.string().max(200).optional() }).strict().optional()
        .describe('If the ball is already with someone else: on whom, and when to follow up.'),
      notes: z.string().optional().describe('What is true now.'),
      tags: z.array(z.string()).optional().describe('Existing tag labels (overview lists them).'),
      schedule: scheduleShape.optional().describe('Required for a commitment; never for a todo.'),
      recurrence: recurrenceShape.optional().describe('For a commitment that repeats, e.g. { unit: "week", every: 2 }.'),
      alerts: alertsShape.optional(),
      chain_with: ITEM_ID.optional().describe('Commitments only: make it a step of the same chain as this item (a new chain of the two if that one is in none). Steps with a date are ordered by it; so it stands behind undated steps that hang below an earlier date (if it comes before those, say so with chain_after); one without a date goes below that item, behind other undated steps there.'),
      chain_after: ITEM_ID.optional().describe('With chain_with: its place in that chain, right after this step.'),
      based_on_seq: z.number().int().min(0),
    },
    a => {
      let id;
      if (a.chain_after != null && a.chain_with == null) throw new DbError('chain_after needs chain_with');
      store.agentTx(a.based_on_seq, () => { id = createItem(store, { ...a, chain: a.chain_with != null ? { with_id: a.chain_with, after_id: a.chain_after } : undefined }); });
      return { created: written(id), ...sameDay(id), ...twins(id) };
    });

  const itemExists = id => { if (!store.get('SELECT 1 AS x FROM items WHERE id = ?', id)) throw new DbError(`there is no item #${id}; find items with search`); };
  const contactExists = id => { if (!store.get('SELECT 1 AS x FROM contacts WHERE id = ?', id)) throw new DbError(`there is no contact #${id}; find contacts with search`); };
  const done = (made, extra = {}) => ({ saved: made.length > 0, pending_review: made.length > 0, ...(made.length ? {} : { note: 'nothing changed: it already was like this' }), ...extra });
  // what a write answers with: the item's line, and its place in its chain (get has the rest)
  const written = id => {
    const i = domain.itemMap()[id], steps = domain.chain(i.chain_id)?.steps;
    return { ...domain.line(i), ...(i.alerts ? { alerts: i.alerts } : {}), ...(steps ? { chain_id: i.chain_id, chain: steps.map(s => `#${s.id} ${s.title}${s.when ? ` (${s.when})` : ''}${s.state === 'open' ? '' : `, ${s.state}`}`) } : {}) };
  };
  // what else takes place that day: an appointment may clash with it
  const sameDay = id => {
    const me = domain.itemMap()[id], d = me.kind === 'event' && me.state === 'open' && me.certainty !== 'window' && me.at_date && me.local.date;
    const other = d ? domain.agenda({ from: d, to: d, kinds: ['event'] }).items.filter(i => i.id !== id) : [];
    return other.length ? { also_that_day: other.map(i => `#${i.id} ${i.title}${i.time ? ` (${i.time}${i.end_time ? `–${i.end_time}` : ''})` : ''}`) } : {};
  };
  // open items called the same: probably a duplicate
  const twins = id => {
    const all = domain.items(), me = all.find(i => i.id === id), words = i => new Set(i.title.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []), mine = words(me);
    // the same words, one title within the other, or the same day and time with a word in common
    const like = i => { const w = words(i), both = [...w].filter(x => mine.has(x)).length; return i.title.trim().toLowerCase() === me.title.trim().toLowerCase() || (both > 0 && (both === Math.min(w.size, mine.size) && both > 1 || (!!me.at_time && i.at_date === me.at_date && i.at_time === me.at_time))); };
    const t = all.filter(i => i.id !== id && i.state === 'open' && !(i.until_date && me.at_date > i.until_date) && !(me.chain_id != null && i.chain_id === me.chain_id) && like(i)).slice(0, 3);
    const past = me.at_date && me.state === 'open' && (me.local.end_date ?? me.local.date) < addDays(today(), -30) ? { check_the_date: `${me.at_date} is long past: is the year right?` } : {};
    const no = domain.rejected(me.title);
    return { ...past, ...(t.length ? { possible_duplicate_of: t.map(i => domain.line(i)) } : {}), ...(no.length ? { note: `similar to what the user turned down before (${no.join('; ')}): tell them, unless they asked for it again` } : {}) };
  };
  const brief = id => domain.line(domain.itemMap()[id]);   // the item exists: itemExists ran first

  tool('update_item',
    'Change one existing item. Only the fields you pass change; pass null to clear a field. notes are replaced as a whole: include what is still true of the old ones (get shows them). Closing: state done or dropped (of a repeating item: the whole series; one date of it: set_occurrence); reopening: state open. Waiting: use set_wait / end_wait. schedule: only what changes of it, the rest stays (move it with at_date, or give it a time with at_time: its length stays the same, unless you pass the end too; null clears a time or an end); at_date null only for a chain step. A series that changes from a day on (another day, time or rhythm): end this one with recurrence.until_date and create a new item from that day; its earlier dates stay. A to-do that gets a date becomes a commitment: pass type "commitment" with its schedule. recurrence: object to set, null to remove. Tags: add_tags / remove_tags (labels).',
    {
      id: ITEM_ID, based_on_seq: basedOn,
      title: z.string().min(1).optional(), summary: z.string().min(1).max(200).optional(),
      notes: z.string().nullable().optional(), state: z.enum(['open', 'done', 'dropped']).optional(),
      type: z.literal('commitment').optional().describe('Only to turn a to-do into a commitment, together with schedule. It keeps its id, notes, tags and history. Cannot be undone by you.'),
      schedule: scheduleChange.optional(), start_later: z.boolean().optional().describe('Only for a repeating item whose first dates do not take place at all: moves its start although dates before it go.'), recurrence: recurrenceShape.nullable().optional(), alerts: alertsShape.optional(),
      add_tags: z.array(z.string()).optional(), remove_tags: z.array(z.string()).optional(),
    },
    a => {
      itemExists(a.id);
      const made = store.agentTx(a.based_on_seq, () => updateItem(store, a.id, a.schedule && a.start_later ? { ...a, schedule: { ...a.schedule, whole: true } } : a));
      return done(made, { item: written(a.id), ...(a.schedule ? sameDay(a.id) : {}),
        ...(made.length && a.schedule?.at_date && !a.recurrence && store.get('SELECT 1 AS x FROM recurrences WHERE item_id = ?', a.id) ? { note: 'this moved all dates of the series. If only one of them moves, put at_date back and use set_occurrence with move_to' }
          : made.length && ['done', 'dropped'].includes(a.state) && store.get('SELECT 1 AS x FROM recurrences WHERE item_id = ?', a.id) ? { note: `this ended the whole series: none of its later dates will come. If only one date was ${a.state}, set state open again and use set_occurrence` } : {}) });
    });

  tool('set_wait',
    'Start waiting on someone for an item (the ball is with them), or change the open wait. contact_id = on whom (find with search, or create with upsert_contact); follow_up_on = the day to chase them (required); since defaults to today. One open wait per item; only open items can wait.',
    { item_id: ITEM_ID, contact_id: z.number().int().positive().optional().describe('Required when starting a wait.'), follow_up_on: DATE.optional().describe('Required when starting a wait.'),
      since: DATE.optional(), note: z.string().max(200).nullable().optional().describe('What you are waiting for, e.g. "confirmation of receipt".'), based_on_seq: basedOn },
    a => { itemExists(a.item_id); return done(store.agentTx(a.based_on_seq, () => setWait(store, a.item_id, a)), { item: brief(a.item_id) }); });

  tool('end_wait',
    'Stop waiting: they answered, or it no longer matters. The wait stays in the item\'s history.',
    { item_id: ITEM_ID, ended_on: DATE.optional().describe('Default today.'), based_on_seq: basedOn },
    a => { itemExists(a.item_id); return done(store.agentTx(a.based_on_seq, () => endWait(store, a.item_id, a.ended_on)), { item: brief(a.item_id) }); });

  tool('set_occurrence',
    'One date of a repeating item, leaving the others as they are: close it (state done or dropped; open reopens it; a past date left open counts as missed), or move just this one to another day or time (move_to, move_time).',
    { item_id: ITEM_ID, on_date: DATE.describe('Its date in the series (series_date in agenda), also when it was moved.'), state: z.enum(['done', 'dropped', 'open']).optional(),
      move_to: DATE.nullable().optional().describe('The day this one takes place instead; null = back to its own date.'), move_time: TIME.nullable().optional().describe('Its start time that day, in the item\'s time zone; null = the usual time.'), based_on_seq: basedOn },
    a => {
      itemExists(a.item_id);
      if (a.state === undefined && a.move_to === undefined && a.move_time === undefined) throw new DbError('say what changes: state, move_to or move_time');
      const made = store.agentTx(a.based_on_seq, () => setOccurrence(store, a.item_id, a.on_date, { state: a.state, date: a.move_to, time: a.move_time }));
      return done(made, { item: brief(a.item_id), next_dates: domain.getItem(a.item_id).recurrence?.next_open_dates });
    });

  tool('chain_item',
    'Put a commitment into a chain (the steps of one process), move it, or take it out. with_id: the chain that item is a step of (a new chain of the two if it is in none); chain_id: that chain; leave: take it out; after_id: right after that step (e.g. in front of undated steps; steps with a date stay in the order of their dates). An item is in at most one chain; a chain left with one dated step goes away by itself. A step without a date always follows one with a date and cannot leave. To-dos cannot be in chains.',
    { item_id: ITEM_ID, with_id: ITEM_ID.optional(), chain_id: z.number().int().positive().optional(), after_id: ITEM_ID.optional(), leave: z.boolean().optional(), based_on_seq: basedOn },
    a => {
      itemExists(a.item_id); if (a.with_id != null) itemExists(a.with_id);
      const made = store.agentTx(a.based_on_seq, () => setChain(store, a.item_id, a));
      return done(made, { chain: domain.chain(domain.itemMap()[a.item_id].chain_id) });
    });

  tool('rename_chain',
    'Give a chain a name (max 80 chars), or null to clear it: without a name it is called after its steps\' main tag. chain_id from get (an item\'s chain).',
    { chain_id: z.number().int().positive(), name: z.string().max(80).nullable(), based_on_seq: basedOn },
    a => done(store.agentTx(a.based_on_seq, () => renameChain(store, a.chain_id, a.name)), { chain: domain.chain(a.chain_id) }));

  // Insert or update one row of a reference table with only the given fields.
  // returns [changes made, key of the row] (the key is the new id for an inserted contact)
  const upsert = (table, pk, a, cols) => {
    const vals = Object.fromEntries(cols.filter(c => a[c] !== undefined).map(c => [c, a[c]]));
    let key = a[pk];
    const made = store.agentTx(a.based_on_seq, () => {
      if (key != null && store.get(`SELECT 1 AS x FROM ${table} WHERE ${pk} = ?`, key)) {
        const keys = Object.keys(vals).filter(k => k !== pk);
        if (keys.length) store.run(`UPDATE ${table} SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE ${pk} = ?`, ...keys.map(k => vals[k]), key);
      } else {
        const keys = Object.keys(vals);
        const r = store.run(`INSERT INTO ${table}(${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map(k => vals[k]));
        if (key == null) key = Number(r.lastInsertRowid);
      }
    });
    return [made, key];
  };

  tool('upsert_contact',
    'Create (leave out id) or update (pass its numeric id) someone the user waits on: a person or an organisation (an office without a named person is fine: kind org). Only the fields you pass change. Search first so you do not create a duplicate. Returns its id + name.',
    { id: z.number().int().positive().optional(), kind: z.enum(['person', 'org']).optional(), name: z.string().min(1).optional(),
      summary: z.string().min(1).max(200).optional().describe('One line: who they are to the user, and how to reach them if known (a phone number or address in it becomes a link).'), org_id: z.number().int().positive().nullable().optional().describe('People only: numeric id of the organisation (kind org) they belong to.'), based_on_seq: basedOn },
    a => {
      if (a.id != null) contactExists(a.id);
      else if (!a.kind || !a.name || !a.summary) throw new DbError('a new contact needs kind, name and summary');
      const twin = a.name && sameContact(store, a.name);
      if (twin && twin.id !== a.id) throw new DbError(`there is already contact #${twin.id} ${twin.name}: use that one (or, if this is someone else, a name that tells them apart)`);
      const [made, id] = upsert('contacts', 'id', a, ['kind', 'name', 'summary', 'org_id']);
      return done(made, { contact: domain.getContact(id) });
    });

  tool('upsert_tag',
    'Create or update a tag (e.g. an organisation, a type like Application, a topic). The label is the tag. Prefer existing tags; overview lists them. A new tag goes to the end of the user\'s order (only they reorder).',
    { label: z.string().min(1).max(60).describe('The tag, e.g. "Health". Case does not matter when it already exists.'),
      rename_to: z.string().min(1).max(60).optional().describe('New label; every item and glossary term follows.'),
      summary: z.string().min(1).max(200).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
      archived: z.boolean().optional().describe('Hide from pickers; stays on old items.'), based_on_seq: basedOn },
    a => {
      const exists = store.get('SELECT label FROM tags WHERE label = ?', a.label.trim());
      if (!exists && !a.summary) throw new DbError('a new tag needs a summary');
      let label;
      const made = store.agentTx(a.based_on_seq, () => { label = saveTag(store, { label: a.rename_to ?? exists?.label ?? a.label, original: exists?.label, summary: a.summary, color: a.color, archived: a.archived }); });
      return done(made, { tag: domain.getTag(label) });
    });

  tool('upsert_glossary',
    'Create or update an abbreviation or alternative name (e.g. DMV = Department of Motor Vehicles). Search uses it to expand queries.',
    { term: z.string().min(1), meaning: z.string().min(1), tag: z.string().nullable().optional().describe('Tag label of the topic it belongs to.'), based_on_seq: basedOn },
    a => { if (a.tag) a.tag = tagLabel(store, a.tag); return done(upsert('glossary', 'term', a, ['term', 'meaning', 'tag'])[0], { term: domain.getTerm(a.term) }); });

  server.registerResource('schema', 'schema://calendar', { title: 'Calendar schema (SQL)', description: 'The full SQLite schema, for the query tool.', mimeType: 'text/plain' },
    async uri => ({ contents: [{ uri: uri.href, text: SCHEMA_SQL }] }));
  // the same guide the server sends on connect, for clients that drop server instructions
  server.registerResource('guide', 'guide://calendar', { title: 'How to use Calendar', description: 'What this server is for, when to use it and the main workflows.', mimeType: 'text/markdown' },
    async uri => ({ contents: [{ uri: uri.href, text: INSTRUCTIONS }] }));
  server.registerPrompt('calendar', { title: 'Work with the Calendar', description: 'Load the guide to Calendar and start with an overview.' },
    () => ({ messages: [{ role: 'user', content: { type: 'text', text: `${INSTRUCTIONS}\n\nStart now: call overview and tell me in a few lines what is overdue, what is due in the next days and what waits for my review.` } }] }));

  return server;
}

// Node http handler for POST/GET/DELETE /mcp (stateless).
export async function handleMcp(req, res, store, domain, body) {
  const server = buildMcpServer(store, domain);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
