// Read-side logic shared by the JSON API and the MCP tools.
// Items and contacts have numeric ids; every reference to one carries its title/name too ("#24 Dentist appointment").
import { today, addDays, diffDays, seriesDates, toZone, zonedInstant, tzShort } from './dates.js';
import { config } from './config.js';
import { parseChange } from './db.js';
import { search as fuzzySearch } from './search.js';

const CLOSED = new Set(['done', 'dropped']);
const UNIT_LABEL = { day: 'day', weekday: 'weekday', week: 'week', month: 'month', year: 'year' };
export const HOME_TZ = config.tz;

// A dated item's times in home time (the zone the user lives in). For a repeating item pass the occurrence date, and
// its record: one that was moved (occ.moved_date, moved_time) keeps the length it has in the series.
export function localTimes(i, date = i.at_date, occ) {
  if (!date) return null;
  const time = occ?.moved_time ?? i.at_time;
  const shift = i.at_date ? diffDays(occ?.moved_date ?? date, i.at_date) : 0;
  date = occ?.moved_date ?? date;
  let endDate = i.end_date ? addDays(i.end_date, shift) : null, endTime = i.end_time;
  if (endTime && time !== i.at_time) {
    const mins = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)), end = mins(endTime) + mins(time) - mins(i.at_time);
    endTime = new Date((((end % 1440) + 1440) % 1440) * 60000).toISOString().slice(11, 16);
    const over = Math.floor(end / 1440); if (over) endDate = addDays(endDate ?? date, over);
  }
  const a = toZone(date, time, i.tz);
  const e = endTime ? toZone(endDate ?? date, endTime, i.tz) : { date: endDate, time: null };
  return {
    date: a.date, time: a.time ?? null, end_date: e.date && e.date !== a.date ? e.date : null, end_time: e.time ?? null,
    // the time as the source states it, when that is not home time
    original: time && i.tz && i.tz !== HOME_TZ ? `${time}${endTime ? '–' + endTime : ''} ${tzShort(i.tz)}` : null,
  };
}

export class Domain {
  constructor(store) { this.s = store; }

  // ── loading ──
  items() {
    const rows = this.s.all('SELECT * FROM item_view');
    const tags = this.s.all('SELECT item_id, tag FROM item_tags');
    const tagMeta = Object.fromEntries(this.s.all('SELECT * FROM tags').map(t => [t.label, t]));
    const byItem = {}, alerts = {};
    for (const a of this.s.all('SELECT * FROM alerts ORDER BY minutes_before')) (alerts[a.item_id] ??= []).push(a.minutes_before);
    for (const t of tags) (byItem[t.item_id] ??= []).push(t.tag);
    for (const r of rows) {
      r.tags = (byItem[r.id] ?? []).sort((a, b) => (tagMeta[a]?.position ?? 0) - (tagMeta[b]?.position ?? 0) || a.localeCompare(b));
      r.color = r.tags.map(t => tagMeta[t]?.color).find(Boolean) ?? null;
      r.local = r.at_date ? localTimes(r) : null;
      r.alerts = r.own_alerts ? alerts[r.id] ?? [] : null;                  // null: the general setting
      delete r.own_alerts;
      r.is_next = !!r.is_next;
      r.needs_date = r.is_next && !r.wait_id;
    }
    this.finished(rows);
    return rows;
  }
  // What was finished (done or dropped) before its day, or without ever having had one, stands on the day it was closed:
  // closed_day, at home. Finished on its day or later, an item stays where it was planned, and so does a series (its dates have
  // states of their own). An undated step has it only if its turn had come: one dropped before that, with the rest of its
  // chain in one save, keeps none. Derived from the change log, never stored: the planned date is still the item's own.
  finished(rows) {
    const day = r => toZone(r.closed_at.slice(0, 10), r.closed_at.slice(11, 16), 'UTC').date;
    for (const r of rows) if (r.at_date && !r.unit && r.closed_at && day(r) < r.local.date) r.closed_day = day(r);
    for (const steps of Map.groupBy(rows.filter(r => r.chain_id != null), r => r.chain_id).values()) {
      let closed = '';                                                   // when the last of the steps before was closed
      for (const s of steps.sort((a, b) => a.chain_pos - b.chain_pos || a.id - b.id)) {
        if (s.state === 'open') break;
        if (!s.at_date && s.closed_at && (s.state === 'done' || s.closed_at > closed)) s.closed_day = day(s);
        if (s.closed_at > closed) closed = s.closed_at;
      }
    }
  }
  // the day an item stands for in a list: its own at home; of a series the next open date, else the last one that took place
  dayOf(i) {
    if (!i.unit) return i.closed_day ?? i.local?.date ?? null;
    const t = today(), next = i.state === 'open' && this.seriesRows(i, t, addDays(t, 1500)).find(r => r.open);
    return (next || this.seriesRows(i, i.at_date, t).at(-1))?.local.date ?? i.local.date;
  }
  itemMap() { return Object.fromEntries(this.items().map(i => [i.id, i])); }
  ref(id, map) {
    const i = map ? map[id] : this.s.get('SELECT id, title FROM items WHERE id = ?', id);
    return i ? `#${i.id} ${i.title}` : (id == null ? null : `#${id} (deleted)`);
  }

  // One line per item, used everywhere.
  line(i, date, occ) {
    const t = today();
    let next = false;
    if (i.unit && !date && i.state === 'open') {          // a series as such: its next open date
      const r = this.seriesRows(i, t, addDays(t, 1500)).find(x => x.open);
      if (r) { date = r.on; occ = r.occ; next = true; }
    }
    const o = { id: i.id, title: i.title, summary: i.summary ?? null, type: i.type, state: i.state, when: (next ? 'next: ' : '') + (whenLabel(i, date, occ) ?? '') || null, tags: i.tags };
    if (i.kind) o.kind = i.kind;
    if (i.wait_id) o.waiting = { on: { id: i.wait_contact_id, name: i.wait_contact }, since: i.wait_since, days: diffDays(t, i.wait_since),
      follow_up_on: i.wait_follow_up_on, follow_up_due: i.wait_follow_up_on <= t, ...(i.wait_note ? { note: i.wait_note } : {}) };
    if (i.draft) o.draft = true;
    if (i.type === 'commitment' && !i.at_date) { o.undated = true; if (i.needs_date) o.needs_date = true; }
    return o;
  }

  // ── news: what the user did since a cursor (their reverts of agent changes are their edits too) ──
  // Each edit is short: when, what it is about, and what changed (no internal keys). With a cursor: the first 100 after it
  // (the changes tool pages on). Without one (a first overview): their latest 30 edits of the last 2 days.
  news(sinceSeq) {
    let since = sinceSeq, edits, more;
    if (since == null) {
      since = this.s.get('SELECT coalesce(max(seq), 0) AS s FROM change_log WHERE at < ?', new Date(Date.now() - 2 * 86400000).toISOString()).s;
      edits = this.s.all("SELECT * FROM change_log WHERE actor = 'web' AND seq > ? ORDER BY seq DESC LIMIT 31", since).reverse();
      more = edits.length > 30; if (more) edits.shift();
    } else {
      edits = this.s.all("SELECT * FROM change_log WHERE actor = 'web' AND seq > ? ORDER BY seq LIMIT 101", since);
      more = edits.length > 100; if (more) edits.pop();
    }
    const map = this.itemMap();
    return {
      since_seq: since,
      user_edits: bySave(edits.map(parseChange).map(c => this.condense(c, map))),
      your_changes_accepted_on: this.s.all(`SELECT DISTINCT c.item_id AS id FROM reviewed r JOIN changes c USING (save_id) WHERE r.at > coalesce((SELECT at FROM change_log WHERE seq = ?), '') AND c.item_id IS NOT NULL ORDER BY 1 LIMIT 100`, since).map(r => this.ref(r.id, map)),
      ...(more ? { more: sinceSeq == null ? 'only the latest 30 edits are shown: the changes tool (actor web) has all' : 'only the first 100 are shown: the changes tool pages on' } : {}),
    };
  }

  // ── overview ──
  overview(sinceSeq) {
    const t = today();
    const all = this.items();
    const open = all.filter(i => !CLOSED.has(i.state));
    const overdue = [];
    const late = (day, entry) => overdue.push({ day, entry });
    for (const i of open) {
      if (!i.at_date) continue;
      if (i.unit) {   // the newest date left open; older ones are history
        const rows = this.seriesRows(i, addDays(t, -60), addDays(t, -1)).filter(r => r.open && (r.local.end_date ?? r.local.date) < t), last = rows.at(-1);
        if (last && i.kind !== 'result') late(last.local.date, { ...this.line(i, last.on, last.occ), series_date: last.on, ...(rows.length > 1 ? { earlier_open_dates: rows.slice(0, -1).map(r => r.on) } : {}) });
      } else if ((i.local.end_date ?? i.local.date) < t && i.kind !== 'result') late(i.local.date, this.line(i));
    }
    // a series once, with its further dates
    const next14 = [], first = new Map();
    for (const x of this.agenda({ from: t, to: addDays(t, 14) }).items) {
      if (first.has(x.id)) (first.get(x.id).also_on ??= []).push(x.date); else { next14.push(x); if (x.series_date) first.set(x.id, x); }
    }
    const waiting = open.filter(i => i.wait_id).sort((a, b) => a.wait_follow_up_on.localeCompare(b.wait_follow_up_on)).map(i => this.line(i));
    const pastResults = open.filter(i => i.kind === 'result' && !i.unit && i.at_date && i.local.date < t).map(i => this.line(i));
    const tagCounts = this.s.all(`SELECT t.label, t.summary, count(DISTINCT a.item_id) AS open_items FROM tags t
      LEFT JOIN item_tags a ON a.tag = t.label AND a.item_id IN (SELECT id FROM items WHERE state = 'open')
      WHERE t.archived = 0 GROUP BY t.label ORDER BY t.position`);
    const pend = this.s.pendingReviews();
    const pending = { changes: pend.length, saves: new Set(pend.map(c => c.save_id)).size, items: new Set(pend.map(c => c.item_id).filter(x => x != null)).size };
    return {
      today: t,
      counts: { open_commitments: open.filter(i => i.type === 'commitment').length, open_todos: open.filter(i => i.type === 'todo').length, waiting: waiting.length,
        drafts: all.filter(i => i.draft).length, closed: all.length - open.length },
      news: this.news(sinceSeq),
      overdue_commitments: overdue.sort((a, b) => a.day.localeCompare(b.day)).map(o => o.entry),
      results_past_date_still_pending: pastResults,
      commitments_next_14_days: next14,
      todos: this.todos().todos,
      steps_needing_a_date: open.filter(i => i.needs_date).map(i => this.line(i)),
      waiting_on_others: waiting,
      follow_ups_due_today_or_earlier: waiting.filter(w => w.waiting.follow_up_due),
      agent_changes_awaiting_review: pending,
      tags: tagCounts,
    };
  }

  // The dates of a series that take place within [from, to] (home time), in order: { on: its date in the series, occ: its
  // record, local, open }. A closed series has only its past and its marked dates left (or its first, if there is nothing else).
  seriesRows(i, from, to) {
    const occ = Object.fromEntries(this.s.all('SELECT on_date, state, moved_date, moved_time FROM occurrences WHERE item_id = ?', i.id).map(o => [o.on_date, o]));
    const closed = CLOSED.has(i.state), t = today();
    const days = new Set(seriesDates(i.at_date, i.unit, i.every, i.until_date, addDays(from, -1), addDays(to, 1)));
    for (const o of Object.values(occ)) if (o.moved_date) days.add(o.on_date);
    return [...days].filter(d => !closed || occ[d] || d < t || (d === i.at_date && !Object.keys(occ).length))
      .map(d => ({ on: d, occ: occ[d], local: localTimes(i, d, occ[d]), open: !closed && (occ[d]?.state ?? 'open') === 'open' }))
      .filter(r => r.local.date >= from && r.local.date <= to)
      .sort((a, b) => (a.local.date + (a.local.time ?? '')).localeCompare(b.local.date + (b.local.time ?? '')));
  }

  // ── agenda: dated items with repeats expanded; dates and times in home time ──
  // steps: also the undated steps whose turn it is, on the day to chase someone (waiting), else today; and what was finished early on the day it was closed (closed_day)
  agenda({ from, to, tags, kinds, include_closed = false, steps = false } = {}) {
    const t = today();
    from ??= t; to ??= addDays(from, 30);
    const out = [];
    const row = (i, l, open, on, occ) => {
      const r = { date: l.date, time: l.time, end_date: l.end_date, end_time: l.end_time, original_time: l.original, ...this.line(i, on, occ) };
      if (on) {
        r.series_date = on;
        if (!open) r.occurrence = occ && occ.state !== 'open' ? occ.state : i.state;
        if (occ?.moved_date) r.moved_from = on;
      }
      // missed is derived, never stored: still open and its last day is before today
      if (open && i.kind !== 'result' && (l.end_date ?? l.date) < t) r.missed = true;
      return r;
    };
    for (const i of this.items()) {
      if (steps && i.closed_day) {
        if (i.closed_day >= from && i.closed_day <= to && hasTag(i, tags)) out.push({ date: i.closed_day, time: null, end_date: null, end_time: null, ...(i.at_date ? { moved_from: i.local.date } : {}), closed_at: i.closed_at, ...this.line(i) });
        continue;
      }
      if (!i.at_date) {
        const date = i.wait_id ? i.wait_follow_up_on : t;
        // on the Schedule: the step whose turn it is, and a later one someone is to be chased about already
        if (steps && (i.is_next || (i.wait_id && i.state === 'open' && i.wait_follow_up_on <= t)) && hasTag(i, tags)) out.push({ date, time: null, end_date: null, end_time: null, ...this.line(i) });
        continue;
      }
      if (!include_closed && CLOSED.has(i.state)) continue;
      if (!hasTag(i, tags)) continue;
      if (kinds?.length && !kinds.includes(i.kind)) continue;
      if (i.unit) {
        for (const r of this.seriesRows(i, from, to)) if (r.open || include_closed) out.push(row(i, r.local, r.open, r.on, r.occ));
      } else if (((i.local.end_date ?? i.local.date) >= from || (steps && i.state === 'open')) && i.local.date <= to) {   // on the Schedule nothing left open drops off the start
        out.push(row(i, i.local, !CLOSED.has(i.state)));
      }
    }
    out.sort((a, b) => (a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? '')));
    return { from, to, items: out };
  }

  // ── the user's own to-do list, in their order ──
  todos({ tags, include_closed = false } = {}) {
    const res = this.items()
      .filter(i => i.type === 'todo' && (include_closed || !CLOSED.has(i.state)))
      .filter(i => hasTag(i, tags))
      .sort((a, b) => a.position - b.position)
      .map(i => ({ ...this.line(i), position: i.position }));
    return { today: today(), todos: res };
  }

  // ── details ──
  getItem(id) {
    const map = this.itemMap();
    const i = map[Number(id)];
    if (!i) return { type: 'not_found', what: 'item', id };
    return { type: 'item', ...this.itemDetail(i, map) };
  }
  getContact(id) {
    const c = this.s.get('SELECT * FROM contacts WHERE id = ?', Number(id));
    if (!c) return { type: 'not_found', what: 'contact', id };
    const map = this.itemMap();
    const waiting_on_them = this.s.all('SELECT item_id FROM waits WHERE contact_id = ? AND ended_on IS NULL', c.id).map(r => this.line(map[r.item_id]));
    const earlier_waits = this.s.all('SELECT item_id, since, ended_on FROM waits WHERE contact_id = ? AND ended_on IS NOT NULL ORDER BY since DESC LIMIT 20', c.id)
      .map(r => ({ since: r.since, ended_on: r.ended_on, item: this.ref(r.item_id, map) }));
    const members = this.s.all('SELECT id, kind, name, summary FROM contacts WHERE org_id = ?', c.id);
    const org = c.org_id ? this.s.get('SELECT id, name, summary FROM contacts WHERE id = ?', c.org_id) : null;
    return { type: 'contact', ...c, org, members, waiting_on_them, earlier_waits, changes: this.changesFor('contacts', String(c.id)) };
  }
  getTag(name) {
    const t = this.s.get('SELECT * FROM tags WHERE label = ?', String(name).trim());
    if (!t) return { type: 'not_found', what: 'tag', label: name, did_you_mean: this.search(name, { limit: 5 }).hits.filter(h => h.type === 'tag').map(h => h.label) };
    const key = t.label;
    const items = Object.values(this.itemMap()).filter(i => i.tags.includes(key));
    return { type: 'tag', ...t, open_items: items.filter(i => !CLOSED.has(i.state)).map(i => this.line(i)),
             closed_items: items.filter(i => CLOSED.has(i.state)).map(i => this.line(i)),
             glossary: this.s.all('SELECT term, meaning FROM glossary WHERE tag = ?', key) };
  }
  getTerm(term) {
    const g = this.s.get('SELECT * FROM glossary WHERE term = ?', term);
    if (!g) return { type: 'not_found', what: 'glossary term', term };
    return { type: 'glossary', ...g, search: this.search(g.meaning, { limit: 5 }).hits };
  }

  itemDetail(i, map) {
    const L = x => (x ? this.line(x) : null);
    const chain = this.chain(i.chain_id, map);
    const relatedIds = new Set([i.id, ...(chain?.steps ?? []).map(r => r.id)]);
    const nearby = Object.values(map)
      .filter(x => !relatedIds.has(x.id) && !CLOSED.has(x.state))
      .map(x => ({ x, n: x.tags.filter(t => i.tags.includes(t)).length }))
      .filter(o => o.n > 0).sort((a, b) => b.n - a.n || String(a.x.local?.date ?? '9').localeCompare(String(b.x.local?.date ?? '9')))
      .slice(0, 6).map(o => ({ shared_tags: o.n, ...L(o.x) }));
    let recurrence = null;
    if (i.unit) {
      const occ = this.s.all('SELECT on_date, state, moved_date, moved_time FROM occurrences WHERE item_id = ? ORDER BY on_date DESC LIMIT 10', i.id);
      const t = today();
      const ahead = this.seriesRows(i, t, addDays(t, 1500));
      recurrence = { unit: i.unit, every: i.every, until_date: i.until_date,
        next_open_dates: ahead.filter(r => r.open).slice(0, 5).map(r => ({ on_date: r.on, date: r.local.date, ...(r.local.time ? { time: r.local.time } : {}), ...(r.occ?.moved_date ? { moved: true } : {}) })),
        upcoming: ahead.filter(r => r.open || r.occ).slice(0, 6).map(r => ({ on_date: r.on, date: r.local.date, ...(r.open ? {} : { state: r.occ.state }), ...(r.occ?.moved_date ? { moved: true } : {}) })),
        last_date: this.seriesRows(i, i.at_date, addDays(t, -1)).at(-1)?.on ?? null,   // the last one that took place
        recorded_occurrences: occ };
    }
    return {
      ...L(i),
      fields: pick(i, ['title', 'summary', 'type', 'state', 'closed_at', 'notes', 'draft', 'position']),
      waiting: L(i).waiting ?? null,
      past_waits: this.s.all(`SELECT w.id, c.id AS contact_id, c.name AS contact, w.since, w.follow_up_on, w.ended_on, w.note FROM waits w
        JOIN contacts c ON c.id = w.contact_id WHERE w.item_id = ? AND w.ended_on IS NOT NULL ORDER BY w.since DESC`, i.id),
      schedule: i.kind ? { ...pick(i, ['kind', 'at_date', 'at_time', 'end_date', 'end_time', 'tz', 'certainty']), home_time: i.local } : null,
      alerts: i.kind ? i.alerts : undefined,
      recurrence,
      tags: this.s.all('SELECT a.tag FROM item_tags a JOIN tags t ON t.label = a.tag WHERE a.item_id = ? ORDER BY t.position', i.id).map(r => r.tag),
      chain, nearby,
      recent_changes: this.changesFor(null, null, i.id, 10, map),
      pending_review: this.s.pendingReviews(i.id).length,
      pending_changes: this.s.pendingNet(i.id).map(c => this.condense(c, map)),
    };
  }

  // a chain: its name (null = called after its main tag), its steps in order
  chain(id, map) {
    if (id == null) return null;
    const c = this.s.get('SELECT * FROM chains WHERE id = ?', id); if (!c) return null;
    map ??= this.itemMap();
    const steps = this.s.all('SELECT item_id FROM schedules WHERE chain_id = ? ORDER BY chain_pos, item_id', id).map(r => this.line(map[r.item_id]));
    return { id: c.id, name: c.name, steps };
  }

  changesFor(tbl, key, itemId, limit = 10, map) {
    const rows = itemId != null
      ? this.s.all('SELECT * FROM change_log WHERE item_id = ? ORDER BY seq DESC LIMIT ?', itemId, limit)
      : this.s.all('SELECT * FROM change_log WHERE tbl = ? AND row_key = ? ORDER BY seq DESC LIMIT ?', tbl, key, limit);
    map ??= this.itemMap();
    return rows.map(parseChange).map(c => this.condense(c, map));
  }

  // newer than since_seq, oldest first; or, with before, the ones older than that seq, newest first (paging back)
  // since: from the start of that day at home
  changes({ since_seq = 0, since, before, actor, item_id, limit = 200 } = {}) {
    const w = ['seq > ?'], p = [since_seq];
    if (since) { w.push('at >= ?'); p.push(new Date(zonedInstant(since, '00:00', HOME_TZ)).toISOString()); }
    if (before != null) { w.push('seq < ?'); p.push(Number(before)); }
    if (actor) { w.push('actor = ?'); p.push(actor); }
    if (item_id != null) { w.push('item_id = ?'); p.push(Number(item_id)); }
    const rows = this.s.all(`SELECT * FROM change_log WHERE ${w.join(' AND ')} ORDER BY seq${before != null ? ' DESC' : ''} LIMIT ?`, ...p, limit + 1).map(parseChange);
    const map = this.itemMap();
    return { changes: rows.slice(0, limit).map(c => this.condense(c, map)), truncated: rows.length > limit, ...(rows.length > limit && before == null ? { next_since_seq: rows[limit - 1].seq } : {}) };
  }

  // a change with readable references (item "#24 Title", contact "@3 Name")
  condense(c, map) {
    const o = condense(c);
    if (c.item_id != null) o.item = this.ref(c.item_id, map);
    if (c.tbl === 'waits' && c.op === 'update') o.contact_id = c.after.contact_id;
    // a time stated in another zone: what it is at home
    if (c.tbl === 'schedules' && c.op === 'update' && c.after.at_date && c.after.at_time && c.after.tz && c.after.tz !== HOME_TZ && ['at_date', 'at_time', 'tz'].some(k => c.before[k] !== c.after[k])) { const l = localTimes(c.after); o.at_home = `${l.date} ${l.time}`; }
    if (c.tbl === 'contacts') { const k = c.after ?? c.before; o.contact = `contact #${k.id} ${k.name}`; }
    if (c.tbl === 'chains') { const k = c.after ?? c.before; o.chain = `chain ${k.id}${k.name ? ' ' + k.name : ''}`; }
    return o;
  }

  // drafts of an agent the user rejected (or items they deleted) in the last half year, called something like q
  rejected(q) {
    const gone = this.s.all("SELECT row_key AS id, substr(at, 1, 10) AS day, json_extract(before, '$.title') AS title, json_extract(before, '$.draft') AS draft FROM change_log WHERE tbl = 'items' AND op = 'delete' AND at > ? ORDER BY seq DESC LIMIT 200", addDays(today(), -180));
    const hits = fuzzySearch(String(q).slice(0, 500), gone.map((g, k) => ({ type: 'gone', id: k, fields: { title: g.title } })), [], 3).hits;
    return hits.map(h => gone[h.id]).map(g => `#${g.id} ${g.title}: ${g.draft ? 'your draft, rejected' : 'deleted'} by the user on ${g.day}`);
  }

  // ── search ──
  search(q, { tags, include_closed = false, limit = 15 } = {}) {
    q = String(q ?? '').slice(0, 500);   // the search compares every word with every word: keep it small
    const map = this.itemMap(), chains = Object.fromEntries(this.s.all('SELECT id, name FROM chains').map(c => [c.id, c.name]));
    const docs = [];
    for (const i of Object.values(map)) {
      if (!include_closed && CLOSED.has(i.state)) continue;
      if (!hasTag(i, tags)) continue;
      docs.push({ type: 'item', id: i.id, fields: { id: String(i.id), title: i.title, summary: i.summary, tags: i.tags.join(' '), notes: i.notes, chain: chains[i.chain_id], wait: i.wait_id && i.state === 'open' ? i.wait_contact : null } });
    }
    if (!tags?.length) {
      for (const c of this.s.all('SELECT * FROM contacts')) docs.push({ type: 'contact', id: c.id, fields: { title: c.name, summary: c.summary } });
      for (const t of this.s.all('SELECT * FROM tags')) docs.push({ type: 'tag', id: t.label, fields: { title: t.label, summary: t.summary } });
      for (const g of this.s.all('SELECT * FROM glossary')) docs.push({ type: 'glossary', id: g.term, fields: { title: g.term, summary: g.meaning } });
    }
    const glossary = this.s.all('SELECT term, meaning FROM glossary');
    const { hits, expanded, suggestions, partial } = fuzzySearch(q, docs, glossary, limit);
    const contacts = Object.fromEntries(this.s.all('SELECT * FROM contacts').map(c => [c.id, c]));
    const tagRows = Object.fromEntries(this.s.all('SELECT * FROM tags').map(t => [t.label, t]));
    const out = hits.map(h => {
      const base = { type: h.type, score: Math.round(h.score * 100) / 100, matched: h.matched };
      if (h.type === 'item') {
        const i = map[h.id];
        const chain = i.chain_id == null ? [] : this.s.all('SELECT item_id FROM schedules WHERE chain_id = ? AND item_id <> ? ORDER BY chain_pos, item_id', i.chain_id, i.id)
          .slice(0, 6).map(r => ({ id: r.item_id, title: map[r.item_id]?.title, summary: map[r.item_id]?.summary }));
        return { ...base, ...this.line(i), ...(chain.length ? { chain_id: i.chain_id, chain_steps: chain } : {}) };
      }
      if (h.type === 'contact') { const c = contacts[h.id]; return { ...base, id: c.id, name: c.name, summary: c.summary, kind: c.kind }; }
      if (h.type === 'tag') { const t = tagRows[h.id]; return { ...base, label: t.label, title: t.label, summary: t.summary }; }
      return { ...base, term: h.id, title: h.id, summary: glossary.find(g => g.term === h.id)?.meaning };
    });
    const seen = new Set();
    const dedup = out.filter(o => { const k = `${o.type}:${o.id ?? o.label ?? o.term}`; if (seen.has(k)) return false; seen.add(k); return true; });
    return { query: q, expanded_terms: expanded, hits: dedup, ...(partial ? { note: 'nothing has all these words: these have some of them' } : {}), ...(dedup.length ? {} : { did_you_mean: suggestions }) };
  }
}

// ── helpers ──
// tag filter by label, case-insensitive ("tax" finds Tax); no filter = everything
function hasTag(i, tags) {
  if (!tags?.length) return true;
  const want = tags.map(t => String(t).trim().toLowerCase());
  return i.tags.some(t => want.includes(t.toLowerCase()));
}
function pick(o, keys) { return Object.fromEntries(keys.map(k => [k, o[k] ?? null])); }

// "2027-01-14 17:00 (12:00 New York)", "between 2027-02-24 and 2027-03-04", all in home time
function whenLabel(i, date, occ) {
  if (i.type === 'todo') return null;
  if (!i.at_date) return null;
  const l = localTimes(i, date ?? i.at_date, occ);
  let s;
  if (i.certainty === 'window') s = `one day between ${l.date} and ${l.end_date ?? i.end_date}`;
  else {
    s = l.date + (l.time ? ` ${l.time}` : '');
    if (l.end_date) s += ` – ${l.end_date}${l.end_time ? ' ' + l.end_time : ''}`;
    else if (l.end_time) s += `–${l.end_time}`;
  }
  if (l.original) s += ` (${l.original})`;
  if (occ?.moved_date) s += ` (moved from ${occ.moved_date === date ? 'its usual time' : date})`;
  if (i.unit) s += ` (every ${i.every > 1 ? i.every + ' ' : ''}${UNIT_LABEL[i.unit]}${i.every > 1 ? 's' : ''}${i.until_date ? ` until ${i.until_date}` : ''})`;
  return s;
}

// the user's edits, one entry per save and thing: { at, about, changes: { items: { state: [old, new] }, "added item_tags": {…} } }
function bySave(edits) {
  const out = new Map();
  for (const c of edits) {
    const about = c.item ?? c.contact ?? c.chain ?? `${c.table} ${c.row}`, key = `${c.save} ${about}`;
    const e = out.get(key) ?? { at: c.at, ...(c.revert ? { reverted: true } : {}), about: c.op === 'delete' && c.table === 'items' ? `${c.row_data.draft ? 'rejected draft' : 'deleted item'} #${c.row} ${c.row_data.title}` : about, changes: {} };
    out.set(key, e);
    const { item_id, id, draft, ...rest } = c.row_data ?? {};
    let what = c.diff ? c.table : `${c.op === 'insert' ? 'added' : 'removed'} ${c.table}`;
    for (let n = 2; what in e.changes; n++) what = `${what.replace(/ \(\d+\)$/, '')} (${n})`;
    e.changes[what] = c.diff ?? rest;
  }
  return [...out.values()];
}

export function condense(c) {
  const o = { seq: c.seq, ...(c.seqs ? { seqs: c.seqs, saves: c.saves, writes: c.writes } : {}), save: c.save_id, at: c.at, actor: c.actor, ...(c.is_revert ? { revert: true } : {}), op: c.op, table: c.tbl, row: c.row_key, item_id: c.item_id };
  if (c.op === 'update') {
    o.diff = {};
    for (const k of Object.keys(c.after)) if ((c.before[k] ?? null) !== (c.after[k] ?? null)) o.diff[k] = [c.before[k], c.after[k]];
  } else {
    o.row_data = Object.fromEntries(Object.entries(c.after ?? c.before).filter(([, v]) => v !== null));
  }
  return o;
}
