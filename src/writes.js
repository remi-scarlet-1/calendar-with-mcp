// Item writes shared by the web API (actor web) and the MCP tools (actor agent). Call inside store.tx.
import { DbError } from './db.js';
import { today, validZone } from './dates.js';
import { config } from './config.js';

export const CLOSED = ['done', 'dropped'];
export const ITEM_FIELDS = ['title', 'summary', 'state', 'notes'];
const SCHED_FIELDS = ['kind', 'at_date', 'at_time', 'end_date', 'end_time', 'tz', 'certainty'];
const blank = v => (v === '' || v === undefined ? null : v);

// Closing (done / dropped) also ends an open wait (trigger). When it was closed comes from the change log.
function withStateFields(store, id, f) {
  if (f.state === 'waiting') throw new DbError('waiting is not a state: start a wait instead (on whom, and when to follow up)');
  return f;
}

// Start waiting on someone, or change the open wait (other person, follow-up day, note). Needs who and when to chase;
// since defaults to today (kept when the wait is already open).
export function setWait(store, itemId, w) {
  const it = store.get('SELECT id, title, state FROM items WHERE id = ?', itemId);
  if (!it) throw new DbError(`there is no item #${itemId}`);
  const cur = store.get('SELECT id, contact_id, since, follow_up_on, note FROM waits WHERE item_id = ? AND ended_on IS NULL', itemId);
  const contact = w.contact_id ?? cur?.contact_id, follow = blank(w.follow_up_on) ?? cur?.follow_up_on;
  if (!contact) throw new DbError('a wait needs someone to wait on (contact_id)');
  if (!store.get('SELECT 1 AS x FROM contacts WHERE id = ?', contact)) throw new DbError(`there is no contact #${contact}`);
  if (!follow) throw new DbError('a wait needs a day to follow up on (follow_up_on)');
  const since = blank(w.since) ?? cur?.since ?? today();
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
  store.run('UPDATE waits SET ended_on = ? WHERE id = ?', blank(ended_on) ?? today(), cur.id);
}

// New item. type: commitment (set by someone else, always has a date) or todo (the user's own, never a date;
// goes to the bottom of their list unless a position is given). Without a type: dated = commitment, else todo.
export function createItem(store, a) {
  const f = withStateFields(store, null, { state: a.state ?? 'open' });
  const type = a.type ?? (a.schedule ? 'commitment' : 'todo');
  if (type === 'todo' && a.schedule) throw new DbError('a todo has no date: make it a commitment if it has one');
  if (type === 'commitment' && !a.schedule?.at_date) throw new DbError('a commitment always has a date: give it a schedule (if only a range is known: certainty window, in the form Day: Not known yet), or make it a todo while nothing is announced');
  const r = store.run(`INSERT INTO items(title, summary, type, state, notes) VALUES (?,?,?,?,?)`,
    a.title, blank(a.summary), type, f.state, blank(a.notes));
  const id = Number(r.lastInsertRowid);
  if (type === 'todo') {
    const pos = a.position ?? store.get('SELECT coalesce(max(position), 0) + 1 AS p FROM todos').p;
    if (a.position) store.run('UPDATE todos SET position = position + 1 WHERE position >= ?', a.position);
    store.run('INSERT INTO todos(item_id, position) VALUES (?,?)', id, pos);
  }
  if (a.schedule) setSchedule(store, id, a.schedule);
  if (a.recurrence) { if (!a.schedule) throw new DbError('a repeat needs a date (schedule)'); setRecurrence(store, id, a.recurrence); }
  if (a.tags) setTags(store, id, a.tags);
  if (a.wait) setWait(store, id, a.wait);
  return id;
}

// Partial update: only the keys present in `a` change (null clears).
export function updateItem(store, id, a) {
  const it = store.get('SELECT id, type, title FROM items WHERE id = ?', id);
  if (!it) throw new DbError(`there is no item #${id}`);
  if (a.type !== undefined && a.type !== it.type) throw new DbError(`#${id} ${it.title} is a ${it.type}; the type is fixed. Create a new item and link it instead.`);
  if (it.type === 'todo' && a.schedule) throw new DbError('a todo has no date: create a commitment and link it instead');
  const f = {};
  for (const k of ITEM_FIELDS) if (a[k] !== undefined) f[k] = blank(a[k]);
  withStateFields(store, id, f);
  const keys = Object.keys(f);
  if (keys.length) store.run(`UPDATE items SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map(k => f[k]), id);
  if (a.schedule !== undefined && it.type === 'commitment') setSchedule(store, id, a.schedule);
  if (a.recurrence !== undefined) setRecurrence(store, id, a.recurrence);
  if (Array.isArray(a.tags)) setTags(store, id, a.tags);
  for (const t of a.remove_tags ?? []) store.run('DELETE FROM item_tags WHERE item_id = ? AND tag = ?', id, tagLabel(store, t));
  for (const t of a.add_tags ?? []) store.run('INSERT OR IGNORE INTO item_tags(item_id, tag) VALUES (?, ?)', id, tagLabel(store, t));
}

// Set or replace the date. null removes it (and its repeat): only possible while the item is being deleted.
export function setSchedule(store, id, s) {
  if (!s) {
    store.run('DELETE FROM recurrences WHERE item_id = ?', id);
    store.run('DELETE FROM schedules WHERE item_id = ?', id);
    return;
  }
  if (blank(s.tz) != null && !validZone(s.tz)) throw new DbError(`unknown time zone "${s.tz}": use an IANA name such as America/New_York or UTC`);
  const v = SCHED_FIELDS.map(c => blank(s[c]) ?? (c === 'tz' ? config.tz : c === 'certainty' ? 'fixed' : null));
  if (store.get('SELECT 1 AS x FROM schedules WHERE item_id = ?', id))
    store.run(`UPDATE schedules SET ${SCHED_FIELDS.map(c => `${c} = ?`).join(', ')} WHERE item_id = ?`, ...v, id);
  else store.run(`INSERT INTO schedules(item_id, ${SCHED_FIELDS.join(', ')}) VALUES (?, ${SCHED_FIELDS.map(() => '?').join(', ')})`, id, ...v);
}

export function setRecurrence(store, id, r) {
  const cur = store.get('SELECT 1 AS x FROM recurrences WHERE item_id = ?', id);
  if (!r) { if (cur) store.run('DELETE FROM recurrences WHERE item_id = ?', id); return; }
  const v = [r.unit, Number(r.every) || 1, blank(r.until_date)];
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

// ── Chains: commitments that follow each other, in the order of their dates ──
const chainOf = (store, id) => {
  const s = store.get('SELECT s.chain_id FROM schedules s WHERE s.item_id = ?', Number(id));
  if (!s) {
    const it = store.get('SELECT type, title FROM items WHERE id = ?', Number(id));
    if (!it) throw new DbError(`there is no item #${id}`);
    throw new DbError(`#${id} ${it.title} is a to-do: only commitments (items with a date) can be steps of a chain`);
  }
  return s.chain_id;
};
// Put item id into a chain: the chain of item with_id (a new chain of the two when that one has none yet), or
// chain_id. leave = take it out of its chain. A chain left with one step goes away by itself (schema rule).
export function setChain(store, id, { with_id, chain_id, leave = false } = {}) {
  id = Number(id);
  const cur = chainOf(store, id);
  if (leave) { if (cur != null) store.run('UPDATE schedules SET chain_id = NULL WHERE item_id = ?', id); return null; }
  let target;
  if (chain_id != null) {
    target = Number(chain_id);
    if (!store.get('SELECT 1 AS x FROM chains WHERE id = ?', target)) throw new DbError(`there is no chain ${chain_id}`);
  } else if (with_id != null) {
    with_id = Number(with_id);
    if (with_id === id) throw new DbError('pick another item to chain this one with');
    target = chainOf(store, with_id);
    if (target == null) {
      target = Number(store.run('INSERT INTO chains(name) VALUES (NULL)').lastInsertRowid);
      store.run('UPDATE schedules SET chain_id = ? WHERE item_id = ?', target, with_id);
    }
  } else throw new DbError('say which chain: with_id (chain it with that item) or chain_id, or leave');
  if (cur !== target) store.run('UPDATE schedules SET chain_id = ? WHERE item_id = ?', target, id);
  return target;
}
// Name a chain (null or empty: no name, it is called after its main tag)
export function renameChain(store, chainId, name) {
  if (!store.get('SELECT 1 AS x FROM chains WHERE id = ?', Number(chainId))) throw new DbError(`there is no chain ${chainId}`);
  const n = String(name ?? '').trim();
  if (n.length > 80) throw new DbError('a chain name is at most 80 characters');
  store.run('UPDATE chains SET name = ? WHERE id = ?', n || null, Number(chainId));
}

// Create or change a tag. original = its current label when renaming (the new label carries through to every
// item and glossary term). A new tag goes to the end of the order.
export function saveTag(store, t) {
  const label = String(t.label ?? '').trim();
  if (!label) throw new DbError('a tag needs a label');
  const orig = t.original != null ? store.get('SELECT label FROM tags WHERE label = ?', t.original) : store.get('SELECT label FROM tags WHERE label = ?', label);
  const cols = ['summary', 'color', 'archived'].filter(c => t[c] !== undefined);
  const val = c => (c === 'archived' ? Number(t[c] ? 1 : 0) : blank(t[c]));
  if (orig) {
    store.run(`UPDATE tags SET label = ?${cols.map(c => `, ${c} = ?`).join('')} WHERE label = ?`, label, ...cols.map(val), orig.label);
  } else {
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

export function setOccurrence(store, id, on_date, state) {
  store.run('DELETE FROM occurrences WHERE item_id = ? AND on_date = ?', id, on_date);
  if (state && state !== 'open') store.run('INSERT INTO occurrences(item_id, on_date, state) VALUES (?,?,?)', id, on_date, state);
}

// the user's order of their to-dos: ids top to bottom; the rest keep their order below them.
export function orderTodos(store, ids) {
  ids = ids.map(Number);
  const rest = store.all('SELECT item_id FROM todos ORDER BY position').map(r => r.item_id).filter(x => !ids.includes(x));
  [...ids, ...rest].forEach((id, k) => store.run('UPDATE todos SET position = ? WHERE item_id = ? AND position IS NOT ?', k + 1, id, k + 1));
}
