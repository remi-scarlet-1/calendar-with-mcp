// Item writes shared by the web API (actor web) and the MCP tools (actor agent). Call inside store.tx.
import { DbError } from './db.js';
import { today, validZone, addDays, diffDays, seriesDates, weekday } from './dates.js';
import { config } from './config.js';

const ITEM_FIELDS = ['title', 'summary', 'state', 'notes'];
const SCHED_FIELDS = ['kind', 'at_date', 'at_time', 'end_date', 'end_time', 'tz', 'certainty'];
const blank = v => (v === '' || v === undefined ? null : v);

// ── checks with messages a person can act on (the schema has the same rules as a last resort) ──
export const validDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const minutes = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const validTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const needDate = (d, what) => { if (d != null && !validDate(d)) throw new DbError(`${what}: “${d}” is not a real date (yyyy-mm-dd)`); return d; };
const getItem = (store, id) => {
  const it = store.get('SELECT id, type, state, title FROM items WHERE id = ?', id);
  if (!it) throw new DbError(`there is no item #${id}`);
  return it;
};
// the item's own columns present in `a` (null clears)
function itemFields(a) {
  const f = {};
  for (const k of ITEM_FIELDS) if (a[k] !== undefined) f[k] = blank(a[k]);
  if ('title' in f && !String(f.title ?? '').trim()) throw new DbError('an item needs a title');
  if (f.summary != null && f.summary.length > 200) throw new DbError(`the summary is one line of at most 200 characters (this one has ${f.summary.length})`);
  for (const k of ['title', 'summary']) if (f[k] != null) f[k] = String(f[k]).replace(/\s*[\r\n]+\s*/g, ' ');   // one line
  if (f.title?.length > 200) throw new DbError(`a title is at most 200 characters (this one has ${f.title.length}): put the rest in the notes`);
  if (f.notes?.length > 20000) throw new DbError(`notes are at most 20000 characters (these have ${f.notes.length})`);
  if (f.state === 'waiting') throw new DbError('waiting is not a state: start a wait instead (on whom, and when to follow up)');
  if ('state' in f && !['open', 'done', 'dropped'].includes(f.state)) throw new DbError('state is open, done or dropped');
  return f;
}

// Start waiting on someone, or change the open wait (other person, follow-up day, note). Needs who and when to chase;
// since defaults to today (kept when the wait is already open).
export function setWait(store, itemId, w) {
  const it = getItem(store, itemId);
  const cur = store.get('SELECT id, contact_id, since, follow_up_on, note FROM waits WHERE item_id = ? AND ended_on IS NULL', itemId);
  const contact = w.contact_id ?? cur?.contact_id, follow = blank(w.follow_up_on) ?? cur?.follow_up_on;
  if (!contact) throw new DbError('a wait needs someone to wait on (contact_id)');
  if (!store.get('SELECT 1 AS x FROM contacts WHERE id = ?', contact)) throw new DbError(`there is no contact #${contact}`);
  if (!follow) throw new DbError('a wait needs a day to follow up on (follow_up_on)');
  const since = blank(w.since) ?? cur?.since ?? today();
  needDate(follow, 'follow up on'); needDate(since, 'since');
  if (follow < since) throw new DbError(`the follow-up day ${follow} is before the wait started (${since})`);
  const note = w.note !== undefined ? blank(w.note) : cur?.note ?? null;
  if (cur) store.run('UPDATE waits SET contact_id = ?, since = ?, follow_up_on = ?, note = ? WHERE id = ?', contact, since, follow, note, cur.id);
  else {
    if (it.state !== 'open') throw new DbError(`#${it.id} ${it.title} is ${it.state}; only an open item can wait on someone`);
    store.run('INSERT INTO waits(item_id, contact_id, since, follow_up_on, note) VALUES (?,?,?,?,?)', itemId, contact, since, follow, note);
  }
}

// Stop waiting (they answered, or it no longer matters). The wait stays as history.
export function endWait(store, itemId, ended_on) {
  const cur = store.get('SELECT id, since FROM waits WHERE item_id = ? AND ended_on IS NULL', itemId);
  if (!cur) throw new DbError(`#${itemId} is not waiting on anyone`);
  const end = needDate(blank(ended_on), 'ended on') ?? today();
  if (end < cur.since) throw new DbError(`the wait started on ${cur.since}: it cannot end before that`);
  store.run('UPDATE waits SET ended_on = ? WHERE id = ?', end, cur.id);
}

const NO_DATE = 'a commitment always has a date: give it a schedule (if only a range is known, the range it falls in), chain it as a later step whose date comes later, or make it a todo';

// New item. type: commitment (belongs on the Schedule: set by someone else, or the user's own target day, kind aim) or
// todo (loose and untimed; goes to the bottom of their list unless a position is given). Without a type: with a
// schedule = commitment, else todo. chain ({ with_id | chain_id, after_id? }) makes it a step; only then may its date be left out.
export function createItem(store, a) {
  const f = itemFields({ ...a, title: a.title ?? null, state: a.state ?? 'open' });
  const type = a.type ?? (a.schedule ? 'commitment' : 'todo');
  if (type === 'todo' && a.schedule) throw new DbError('a todo has no date: make it a commitment if it has one');
  if (type === 'todo' && a.chain) throw new DbError('a to-do cannot be a step of a chain: only commitments can');
  if (type === 'commitment' && !a.schedule) throw new DbError(NO_DATE);
  const id = Number(store.run('INSERT INTO items(title, summary, type, state, notes) VALUES (?,?,?,?,?)',
    f.title, f.summary ?? null, type, f.state, f.notes ?? null).lastInsertRowid);
  if (type === 'todo') {
    if (a.position) store.run('UPDATE todos SET position = position + 1 WHERE position >= ?', a.position);
    addTodoRow(store, id, a.position);
  } else setSchedule(store, id, a.schedule, a.chain);
  if (a.alerts !== undefined) setAlerts(store, id, a.alerts);
  if (a.recurrence) { if (!blank(a.schedule?.at_date)) throw new DbError('a repeat needs a date (schedule)'); setRecurrence(store, id, a.recurrence); }
  if (a.tags) setTags(store, id, a.tags);
  if (a.wait) setWait(store, id, a.wait);
  return id;
}
const addTodoRow = (store, id, position) => store.run('INSERT INTO todos(item_id, position) VALUES (?, ?)',
  id, position ?? store.get('SELECT coalesce(max(position), 0) + 1 AS p FROM todos').p);

// Partial update: only the keys present in `a` change (null clears). type 'commitment' with a schedule turns a to-do into
// a scheduled item, type 'todo' a scheduled one into a to-do (the user only): same id, title, notes, tags, wait and history.
export function updateItem(store, id, a) {
  const it = getItem(store, id), convert = a.type === 'commitment' && it.type === 'todo';
  if (a.type === 'todo' && it.type === 'commitment') { undate(store, id); it.type = 'todo'; }
  if (a.type !== undefined && !['todo', 'commitment'].includes(a.type)) throw new DbError('type is commitment or todo');
  if (it.type === 'todo' && !convert && (a.schedule || a.recurrence)) throw new DbError('a todo has no date: pass type commitment together with the schedule to turn it into a scheduled item');
  if (convert && !a.schedule) throw new DbError('to turn a to-do into a scheduled item, give it a schedule (its kind and date)');
  const f = itemFields(a), keys = Object.keys(f);
  if (keys.length) store.run(`UPDATE items SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map(k => f[k]), id);
  if (convert) {
    store.run("UPDATE items SET type = 'commitment' WHERE id = ?", id);
    store.run('DELETE FROM todos WHERE item_id = ?', id);
  }
  const scheduled = it.type === 'commitment' || convert;
  if (scheduled && a.recurrence === null) setRecurrence(store, id, null);        // before the date, which it may lose
  if (scheduled && a.schedule !== undefined) setSchedule(store, id, a.schedule, convert ? a.chain : undefined);
  if (scheduled && a.recurrence) setRecurrence(store, id, a.recurrence);
  if (a.alerts !== undefined) setAlerts(store, id, a.alerts);
  if (Array.isArray(a.tags)) setTags(store, id, a.tags);
  for (const t of a.remove_tags ?? []) store.run('DELETE FROM item_tags WHERE item_id = ? AND tag = ?', id, tagLabel(store, t));
  for (const t of a.add_tags ?? []) store.run('INSERT OR IGNORE INTO item_tags(item_id, tag) VALUES (?, ?)', id, tagLabel(store, t));
}

// a scheduled item becomes a loose to-do: its date, place in a chain and alerts go
function undate(store, id) {
  if (store.get('SELECT 1 AS x FROM recurrences WHERE item_id = ?', id)) throw new DbError('a repeating item cannot become a to-do: set Repeats to Never first');
  const cur = scheduleOf(store, id);
  if (cur.chain_id != null) checkRest(store, cur);
  store.run('DELETE FROM alerts WHERE item_id = ?', id);
  store.run('DELETE FROM schedules WHERE item_id = ?', id);
  store.run("UPDATE items SET type = 'todo' WHERE id = ?", id);
  addTodoRow(store, id);
}

// An item's own alerts: a list of minutes before it starts (empty = none at all), or null for the general setting.
export const ALERT_MAX = 6;
export function setAlerts(store, id, list) {
  if (!store.get('SELECT 1 AS x FROM schedules WHERE item_id = ?', id)) {
    if (list == null) return;
    throw new DbError('alerts need a scheduled item: a to-do has no date');
  }
  const want = [...new Set((list ?? []).map(Number))];
  if (want.some(m => !Number.isInteger(m) || m < -1439 || m > 40320)) throw new DbError('an alert is at most 4 weeks before the start, in whole minutes');
  if (want.length > ALERT_MAX) throw new DbError(`at most ${ALERT_MAX} alerts for one item`);
  const cur = store.all('SELECT minutes_before AS m FROM alerts WHERE item_id = ?', id).map(r => r.m);
  for (const m of cur) if (!want.includes(m)) store.run('DELETE FROM alerts WHERE item_id = ? AND minutes_before = ?', id, m);
  store.run('UPDATE schedules SET own_alerts = ? WHERE item_id = ? AND own_alerts <> ?', list == null ? 0 : 1, id, list == null ? 0 : 1);
  for (const m of want) if (!cur.includes(m)) store.run('INSERT INTO alerts(item_id, minutes_before) VALUES (?, ?)', id, m);
}

// From date `from` on, a series goes on as a new item with a new date or rhythm; the dates before it stay with the old one.
// instead_of: the date of the old series that the first new one stands for, when it moves to a later day (it goes).
// Returns the new item's id.
export function splitSeries(store, id, { schedule, recurrence, instead_of }) {
  const old = store.get('SELECT * FROM item_view WHERE id = ?', id);
  if (!old?.unit) throw new DbError(`#${id} does not repeat`);
  const start = needDate(blank(schedule?.at_date), 'start');
  if (!start || start <= old.at_date) throw new DbError(`the series starts on ${old.at_date}: choose a later day to go on from`);
  const late = store.get('SELECT max(on_date) AS d FROM occurrences WHERE item_id = ?', id).d;
  // dates marked or moved from then on go along, if the new series has them (only its time changes)
  const rhythm = { unit: old.unit, every: old.every, until_date: old.until_date, ...recurrence }, marked = store.all('SELECT * FROM occurrences WHERE item_id = ? AND on_date >= ? ORDER BY on_date', id, start);
  const kept = marked.length && seriesDates(start, rhythm.unit, Number(rhythm.every), blank(rhythm.until_date), start, late), lost = marked.filter(o => !kept.includes(o.on_date));
  if (lost.length) throw new DbError(`${lost.at(-1).on_date} is already marked: go on from a day after it`);
  const gone = needDate(blank(instead_of), 'instead of');
  const until = addDays(gone && gone < start && gone > (late ?? '') && gone > old.at_date ? gone : start, -1);
  if (old.until_date && old.until_date < start) throw new DbError(`the series ends on ${old.until_date}`);
  const next = createItem(store, { title: old.title, summary: old.summary, notes: old.notes, type: 'commitment', tags: store.all('SELECT tag FROM item_tags WHERE item_id = ?', id).map(r => r.tag),
    schedule: { ...old, ...schedule }, recurrence: rhythm,
    alerts: old.own_alerts ? store.all('SELECT minutes_before AS m FROM alerts WHERE item_id = ?', id).map(r => r.m) : undefined });
  for (const o of marked) { store.run('DELETE FROM occurrences WHERE item_id = ? AND on_date = ?', id, o.on_date); setOccurrence(store, next, o.on_date, { state: o.state, date: o.moved_date, time: o.moved_time }); }
  store.run('UPDATE recurrences SET until_date = ? WHERE item_id = ?', until, id);
  return next;
}

function checkSchedule(s) {
  if (!['aim', 'due', 'event', 'result'].includes(s.kind)) throw new DbError('kind is aim, due, event or result');
  if (!validZone(s.tz)) throw new DbError(`unknown time zone "${s.tz}": use an IANA name such as America/New_York or UTC`);
  if (s.at_date == null) {
    if (s.at_time || s.end_date || s.end_time) throw new DbError('a time or an end needs a start date');
    s.certainty = 'fixed';
    return s;
  }
  needDate(s.at_date, 'start'); needDate(s.end_date, 'end');
  for (const t of [s.at_time, s.end_time]) if (t != null && !validTime(t)) throw new DbError(`“${t}” is not a time (HH:MM)`);
  if (s.end_date && s.end_date < s.at_date) throw new DbError('it ends before it starts');
  if (s.end_time && !s.at_time) throw new DbError('an end time needs a start time');
  // 22:00 to 06:00 is the next day
  if (s.end_time && s.end_time < s.at_time && !s.end_date && s.certainty !== 'window' && minutes(s.end_time) + 1440 - minutes(s.at_time) <= 720) s.end_date = addDays(s.at_date, 1);
  if (s.end_time && s.end_time <= s.at_time && !(s.end_date > s.at_date)) throw new DbError('it ends before it starts: for an end after midnight, set the end date too');
  if (s.certainty === 'window' && !(s.end_date > s.at_date)) throw new DbError('one day within a range needs the range it falls in: an end date after the start');
  return s;
}

// A change to a schedule holds only what changes; the rest stays. What depends on the start moves with it unless it is
// given too: an event keeps its length. A new date for a day that was not known yet makes it known.
function mergeSchedule(cur, s) {
  const has = k => s[k] !== undefined, out = Object.fromEntries(SCHED_FIELDS.map(k => [k, has(k) ? blank(s[k]) : cur[k]]));
  if (has('at_date') && !out.at_date) { for (const k of ['at_time', 'end_date', 'end_time', 'certainty']) if (!has(k)) out[k] = null; return out; }
  if (cur.certainty === 'window' && !has('end_date') && (has('certainty') ? out.certainty === 'fixed' : has('at_date'))) { out.certainty = 'fixed'; out.end_date = null; }
  else if (cur.end_date && cur.at_date && !has('end_date')) out.end_date = addDays(cur.end_date, diffDays(out.at_date, cur.at_date));
  if (cur.end_time && has('at_time') && !has('end_time')) {
    if (!out.at_time) out.end_time = null;
    else if (validTime(out.at_time)) {
      const end = minutes(cur.end_time) + minutes(out.at_time) - minutes(cur.at_time), over = Math.floor(end / 1440);
      out.end_time = new Date((end - over * 1440) * 60000).toISOString().slice(11, 16);
      if (over && !has('end_date')) { out.end_date = addDays(out.end_date ?? out.at_date, over); if (out.end_date === out.at_date) out.end_date = null; }
    }
  }
  return out;
}

// Set the schedule, or change what `s` holds of it. at_date null: a chain step whose date is not known yet. chain: put a new one straight into a chain.
export function setSchedule(store, id, s, chain) {
  if (!s) throw new DbError(NO_DATE);
  const cur = store.get('SELECT * FROM schedules WHERE item_id = ?', id);
  const whole = !!s.whole;
  if (cur) s = mergeSchedule(cur, s);
  const v = checkSchedule(Object.fromEntries(SCHED_FIELDS.map(c => [c, blank(s[c]) ?? (c === 'tz' ? config.tz : c === 'certainty' ? 'fixed' : null)])));
  if (!v.at_date && !(cur ? cur.chain_id != null : chain)) throw new DbError(NO_DATE);
  if (cur?.at_date && v.at_date !== cur.at_date && store.get('SELECT 1 AS x FROM occurrences WHERE item_id = ?', id)) throw new DbError(RECORDED);
  if (cur?.at_date && !whole) checkStart(store, id, cur.at_date, v.at_date);
  const vals = SCHED_FIELDS.map(c => v[c]);
  if (cur) {
    store.run(`UPDATE schedules SET ${SCHED_FIELDS.map(c => `${c} = ?`).join(', ')} WHERE item_id = ?`, ...vals, id);
    const rep = store.get('SELECT unit, until_date FROM recurrences WHERE item_id = ?', id);
    if (rep && v.at_date) checkWeekday(rep.unit, v.at_date);
    if (rep?.until_date && rep.until_date < v.at_date) throw new DbError('the repeat ends before the first date');
    settleStep(store, id);
    if (cur.at_date && !v.at_date) needAnchor(stepsOf(store, cur.chain_id));
    return;
  }
  const at = chain ? chainPlace(store, id, v, chain) : { chain_id: null, chain_pos: null };
  store.run(`INSERT INTO schedules(item_id, ${SCHED_FIELDS.join(', ')}, chain_id, chain_pos) VALUES (?, ${SCHED_FIELDS.map(() => '?').join(', ')}, ?, ?)`, id, ...vals, at.chain_id, at.chain_pos);
}

// a series that starts later than its second date would silently lose the ones before: ask (whole: it really starts later)
function checkStart(store, id, from, to) {
  const r = to > from && store.get('SELECT unit, every, until_date FROM recurrences WHERE item_id = ?', id);
  const gone = r ? seriesDates(from, r.unit, r.every, r.until_date, from, addDays(to, -1)) : [];
  if (gone.length > 1) throw new DbError(`starting on ${to} would drop its dates before that (${gone.slice(0, 3).join(', ')}${gone.length > 3 ? ` and ${gone.length - 3} more` : ''}). To change the series from a day on, end this one with an “until” date and create a new item for what comes after`);
}
const checkWeekday = (unit, date) => { if (unit === 'weekday' && [0, 6].includes(weekday(date))) throw new DbError('a repeat on weekdays starts on one, Monday to Friday'); };
const RECORDED = 'some dates of this repeat are already marked or moved, so its start and rhythm stay: end it with an “until” date and create a new item for what comes after';
export function setRecurrence(store, id, r) {
  const cur = store.get('SELECT unit, every FROM recurrences WHERE item_id = ?', id);
  const recorded = cur && store.get('SELECT 1 AS x FROM occurrences WHERE item_id = ?', id);
  if (!r) {
    if (recorded) throw new DbError(RECORDED);
    if (cur) store.run('DELETE FROM recurrences WHERE item_id = ?', id);
    return;
  }
  const v = [r.unit, Number(r.every) || 1, needDate(blank(r.until_date), 'until')], start = store.get('SELECT at_date FROM schedules WHERE item_id = ?', id)?.at_date;
  if (!start) throw new DbError('a repeat needs a date');
  if (!['day', 'weekday', 'week', 'month', 'year'].includes(v[0])) throw new DbError('a repeat is every so many days, weeks, months or years, or on weekdays');
  if (v[0] === 'weekday' && v[1] !== 1) throw new DbError('on weekdays means every one of them, Monday to Friday');
  checkWeekday(v[0], start);
  if (!Number.isInteger(v[1]) || v[1] < 1) throw new DbError('a repeat is every 1 or more');
  if (v[2] && v[2] < start) throw new DbError('the repeat ends before the first date');
  if (recorded && (cur.unit !== v[0] || cur.every !== v[1])) throw new DbError(RECORDED);
  if (cur) store.run('UPDATE recurrences SET unit = ?, every = ?, until_date = ? WHERE item_id = ?', ...v, id);
  else store.run('INSERT INTO recurrences(item_id, unit, every, until_date) VALUES (?,?,?,?)', id, ...v);
}

// A tag is named by its label; case does not matter ("tax" is Tax). Unknown names are refused, not created.
export function tagLabel(store, name) {
  const t = store.get('SELECT label FROM tags WHERE label = ?', String(name ?? '').trim());
  if (!t) throw new DbError(`there is no tag "${name}"; existing tags: ${store.all('SELECT label FROM tags ORDER BY position').map(r => r.label).join(', ')}`);
  return t.label;
}

export function setTags(store, id, tags) {
  tags = [...new Set(tags.map(t => tagLabel(store, t)))];
  const cur = store.all('SELECT tag FROM item_tags WHERE item_id = ?', id).map(r => r.tag);
  for (const t of cur) if (!tags.includes(t)) store.run('DELETE FROM item_tags WHERE item_id = ? AND tag = ?', id, t);
  for (const t of tags) if (!cur.includes(t)) store.run('INSERT INTO item_tags(item_id, tag) VALUES (?, ?)', id, t);
}

// ── Chains: commitments that follow each other. Dated steps stay in date order; undated ones sit where they were put ──
const stepsOf = (store, chainId) => store.all('SELECT item_id, at_date, at_time, chain_pos FROM schedules WHERE chain_id = ? ORDER BY chain_pos, item_id', chainId);
const later = (a, b) => (a.at_date + (a.at_time ?? '')) > (b.at_date + (b.at_time ?? ''));
const anchored = steps => !steps.length || !!steps[0].at_date;   // an undated step comes after a dated one
const needAnchor = steps => { if (!anchored(steps)) throw new DbError(`a step without a date can only follow one with a date, so the first step of a chain needs one: give #${steps[0].item_id} a date first`); };
const inOrder = steps => { const d = steps.filter(s => s.at_date); return d.every((s, k) => k === 0 || !later(d[k - 1], s)); };
// Where a step belongs among `steps` (without it). Undated steps hang below the dated one before them, so a dated step
// goes in front of the first later one, behind all that hangs below the earlier ones. An undated step goes to the end of
// what hangs below step `below`, else to the end of the chain.
function indexFor(steps, s, below) {
  const blockEnd = k => { while (k < steps.length && !steps[k].at_date) k++; return k; };
  if (!s.at_date) { const b = steps.findIndex(x => x.item_id === below); return b < 0 ? steps.length : blockEnd(b + 1); }
  const k = steps.findIndex(x => x.at_date && later(x, s));
  return k < 0 ? steps.length : k;
}
// a place before steps[k]: between its neighbours, so no other step has to move
function posAt(store, chainId, steps, k) {
  if (!steps.length) return 1;
  if (k <= 0) return steps[0].chain_pos - 1;
  if (k >= steps.length) return steps.at(-1).chain_pos + 1;
  const a = steps[k - 1].chain_pos, b = steps[k].chain_pos, mid = (a + b) / 2;
  if (b - a > 1e-6) return mid;
  steps.forEach((s, j) => { s.chain_pos = j + 1; store.run('UPDATE schedules SET chain_pos = ? WHERE item_id = ?', j + 1, s.item_id); });   // no room left: number them afresh
  return k + 0.5;
}
// after a date changed: if the dated steps are out of order, move this one, and the undated steps that follow it, to where its date belongs
function settleStep(store, id) {
  const cur = store.get('SELECT chain_id FROM schedules WHERE item_id = ?', id);
  if (cur?.chain_id == null) return;
  const steps = stepsOf(store, cur.chain_id);
  if (inOrder(steps)) return;
  const from = steps.findIndex(s => s.item_id === id);
  let to = from + 1; while (to < steps.length && !steps[to].at_date) to++;
  const block = steps.splice(from, to - from);
  for (let k = indexFor(steps, block[0]); block.length; k++) {
    const s = block.shift();
    s.chain_pos = posAt(store, cur.chain_id, steps, k);
    store.run('UPDATE schedules SET chain_pos = ? WHERE item_id = ?', s.chain_pos, s.item_id);
    steps.splice(k, 0, s);
  }
}

const scheduleOf = (store, id) => {
  const s = store.get('SELECT item_id, at_date, at_time, chain_id, chain_pos FROM schedules WHERE item_id = ?', id);
  if (!s) throw new DbError(`#${id} ${getItem(store, id).title} is a to-do: only commitments can be steps of a chain`);
  return s;
};
// the chain and the place in it for step id: { with_id } the chain of that item (a new one of the two if it has none) or
// { chain_id }; after_id: right after that step (an undated step goes anywhere; a dated one only where its date fits)
function chainPlace(store, id, step, { with_id, chain_id, after_id }) {
  let target;
  if (chain_id != null) {
    target = Number(chain_id);
    if (!store.get('SELECT 1 AS x FROM chains WHERE id = ?', target)) throw new DbError(`there is no chain ${chain_id}`);
  } else if (with_id != null) {
    with_id = Number(with_id);
    if (with_id === id) throw new DbError('pick another item to chain this one with');
    target = scheduleOf(store, with_id).chain_id;
    if (target == null) {
      target = Number(store.run('INSERT INTO chains(name) VALUES (NULL)').lastInsertRowid);
      store.run('UPDATE schedules SET chain_id = ?, chain_pos = 1 WHERE item_id = ?', target, with_id);
    }
  } else throw new DbError('say which chain: with_id (chain it with that item) or chain_id, or leave');
  const all = stepsOf(store, target), steps = all.filter(s => s.item_id !== id);
  let k = indexFor(steps, step, with_id);
  if (after_id != null) {
    k = Number(after_id) === 0 ? 0 : steps.findIndex(s => s.item_id === Number(after_id)) + 1;   // 0: first of all
    if (!k && Number(after_id) !== 0) throw new DbError(`#${after_id} is not a step of this chain`);
    if (!inOrder([...steps.slice(0, k), step, ...steps.slice(k)])) throw new DbError('steps with a date stay in the order of their dates: change the date to move this one');
  }
  if (!steps.length || anchored(all)) needAnchor([...steps.slice(0, k), step, ...steps.slice(k)]);
  return { chain_id: target, chain_pos: posAt(store, target, steps, k) };
}
// what stays behind when a step leaves its chain must still start with a date
function checkRest(store, step) {
  const all = stepsOf(store, step.chain_id);
  if (anchored(all)) needAnchor(all.filter(s => s.item_id !== step.item_id));
}
// Put item id into a chain, move it (to another chain, or within its own with after_id), or take it out (leave).
export function setChain(store, id, { with_id, chain_id, after_id, leave = false } = {}) {
  id = Number(id);
  const cur = scheduleOf(store, id);
  if (leave) {
    if (cur.chain_id == null) return null;
    if (!cur.at_date) throw new DbError(`#${id} has no date yet, so it can only be a step of a chain: give it a date first, or make it a to-do`);
    checkRest(store, cur);
    store.run('UPDATE schedules SET chain_id = NULL, chain_pos = NULL WHERE item_id = ?', id);
    return null;
  }
  if (after_id != null && with_id == null && chain_id == null) chain_id = cur.chain_id;
  const at = chainPlace(store, id, cur, { with_id, chain_id, after_id });
  if (cur.chain_id != null && cur.chain_id !== at.chain_id) checkRest(store, cur);
  if (cur.chain_id !== at.chain_id || after_id != null)
    store.run('UPDATE schedules SET chain_id = ?, chain_pos = ? WHERE item_id = ?', at.chain_id, at.chain_pos, id);
  return at.chain_id;
}
// Name a chain (null or empty: no name, it is called after its main tag)
export function renameChain(store, chainId, name) {
  if (!store.get('SELECT 1 AS x FROM chains WHERE id = ?', Number(chainId))) throw new DbError(`there is no chain ${chainId}`);
  const n = String(name ?? '').trim();
  if (n.length > 80) throw new DbError('a chain name is at most 80 characters');
  store.run('UPDATE chains SET name = ? WHERE id = ?', n || null, Number(chainId));
}

// a contact with this name already, whatever its upper and lower case (umlauts too, which SQLite would not see)
export const sameContact = (store, name) => { const n = String(name ?? '').trim().toLowerCase(); return store.all('SELECT id, name FROM contacts').find(c => c.name.trim().toLowerCase() === n); };

// a new tag gets a colour that no other has, unless one is given (the ones to pick from: public/js/refs.js)
const TAG_COLORS = ['#0ea5e9', '#fb923c', '#4ade80', '#a78bfa', '#f87171', '#facc15', '#2dd4bf', '#f472b6', '#7dd3fc', '#a3a3a3'];   // in this order for new tags: neighbours are easy to tell apart

// Create or change a tag. original = its current label when renaming (the new label carries through to every
// item and glossary term). A new tag goes to the end of the order.
export function saveTag(store, t) {
  const label = String(t.label ?? '').trim();
  if (!label) throw new DbError('a tag needs a label');
  const orig = t.original != null ? store.get('SELECT label FROM tags WHERE label = ?', t.original) : undefined;
  const taken = store.get('SELECT label FROM tags WHERE label = ?', label);
  if (taken && taken.label !== orig?.label) throw new DbError(`there is already a tag “${taken.label}”`);
  const cols = ['summary', 'color', 'archived'].filter(c => t[c] !== undefined);
  const val = c => (c === 'archived' ? Number(t[c] ? 1 : 0) : blank(t[c]));
  if (orig) {
    store.run(`UPDATE tags SET label = ?${cols.map(c => `, ${c} = ?`).join('')} WHERE label = ?`, label, ...cols.map(val), orig.label);
    // for the database a new spelling in upper or lower case is the same label: nothing carries it through but this
    if (label !== orig.label) for (const x of ['item_tags', 'glossary']) store.run(`UPDATE ${x} SET tag = ? WHERE tag = ? AND tag <> ? COLLATE BINARY`, label, label, label);
  } else {
    if (t.color === undefined) { const used = store.all('SELECT lower(color) AS c FROM tags').map(r => r.c); t = { ...t, color: TAG_COLORS.find(c => !used.includes(c)) ?? TAG_COLORS[used.length % TAG_COLORS.length] }; cols.push('color'); }
    const pos = store.get('SELECT coalesce(max(position), 0) + 1 AS p FROM tags').p;
    store.run(`INSERT INTO tags(label, position${cols.map(c => ', ' + c).join('')}) VALUES (?, ?${cols.map(() => ', ?').join('')})`, label, pos, ...cols.map(val));
  }
  return label;
}

// the user's order of the tags: labels top to bottom; the rest keep their order below. Renumbered 1..n.
export function orderTags(store, labels) {
  labels = labels.map(l => tagLabel(store, l));
  const rest = store.all('SELECT label FROM tags ORDER BY position, label').map(r => r.label).filter(x => !labels.includes(x));
  [...labels, ...rest].forEach((l, k) => store.run('UPDATE tags SET position = ? WHERE label = ? AND position IS NOT ?', k + 1, l, k + 1));
}

// One date of a repeating item (on_date: its date in the series). Only what is given changes:
// state: done, dropped or open; date and time: where this one moves to (date null: back to where the series has it).
export function setOccurrence(store, id, on_date, { state, date, time } = {}) {
  if (state != null && !['open', 'done', 'dropped'].includes(state)) throw new DbError('state is open, done or dropped');
  needDate(on_date, 'date'); needDate(blank(date), 'move to');
  if (blank(time) != null && !validTime(time)) throw new DbError(`“${time}” is not a time (HH:MM)`);
  const series = store.get('SELECT at_date, at_time, unit, every, until_date FROM schedules JOIN recurrences USING (item_id) WHERE item_id = ?', id);
  if (!series) throw new DbError(`#${id} ${getItem(store, id).title} does not repeat`);
  const cur = store.get('SELECT * FROM occurrences WHERE item_id = ? AND on_date = ?', id, on_date);
  if (!cur) {
    const span = { day: 1, weekday: 4, week: 7, month: 31, year: 366 }[series.unit] * series.every, near = seriesDates(series.at_date, series.unit, series.every, series.until_date, addDays(on_date, -span), addDays(on_date, span));
    if (!near.includes(on_date)) throw new DbError(`${on_date} is not a date of this series${near.length ? `; the nearest are ${near.join(' and ')}` : ''}`);
  }
  const next = { state: state ?? cur?.state ?? 'open', moved_date: cur?.moved_date ?? null, moved_time: cur?.moved_time ?? null };
  if (date !== undefined) { next.moved_date = blank(date); if (next.moved_date == null) next.moved_time = null; }
  if (time !== undefined) next.moved_time = blank(time);
  if (next.moved_time === series.at_time) next.moved_time = null;
  if (next.moved_time) next.moved_date ??= on_date;
  if (next.moved_date === on_date && !next.moved_time) next.moved_date = null;
  if (next.state === 'open' && !next.moved_date) { if (cur) store.run('DELETE FROM occurrences WHERE item_id = ? AND on_date = ?', id, on_date); return; }
  const v = [next.state, next.moved_date, next.moved_time];
  if (cur) store.run('UPDATE occurrences SET state = ?, moved_date = ?, moved_time = ? WHERE item_id = ? AND on_date = ?', ...v, id, on_date);
  else store.run('INSERT INTO occurrences(state, moved_date, moved_time, item_id, on_date) VALUES (?,?,?,?,?)', ...v, id, on_date);
}

// the user's order of their to-dos: ids top to bottom; the rest keep their order below them.
export function orderTodos(store, ids) {
  ids = ids.map(Number);
  const all = store.all('SELECT item_id, position, state FROM todos JOIN items ON id = item_id ORDER BY position'), places = all.filter(r => ids.includes(r.item_id)).map(r => r.position);
  // all the open ones: they swap places among themselves, the finished ones stay where they are
  if (all.every(r => r.state !== 'open' || ids.includes(r.item_id)) && places.length === ids.length && new Set(places).size === ids.length) return ids.forEach((id, k) => store.run('UPDATE todos SET position = ? WHERE item_id = ? AND position IS NOT ?', places[k], id, places[k]));
  const rest = all.map(r => r.item_id).filter(x => !ids.includes(x));
  [...ids, ...rest].forEach((id, k) => store.run('UPDATE todos SET position = ? WHERE item_id = ? AND position IS NOT ?', k + 1, id, k + 1));
}
