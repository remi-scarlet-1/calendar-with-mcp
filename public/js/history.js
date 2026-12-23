// The change log in words, for Review, Changes and the details pane. A change is one row of one table (as the server
// condenses it: op, table, row, item_id, diff {field: [old, new]} or row_data). Changes are grouped by what they are
// about (their subject: an item, a tag, a contact, a glossary term, a chain) and spelled out as short lines:
// "State  Open → Done", "Tags  +Tax −Work", "Created as a draft".
import { h, localDay, localTime, inZone } from './util.js';
import { S, CLOSED, short } from './core.js';
import { KIND, ST_LABEL, kindIcon, refIcon, whatCell, tagDot } from './ui.js';
import { chainLabel, chainSteps } from './chains.js';
import { alertWords } from './item-alerts.js';

// ── subjects ──
// the key of what a change is about; for an item its id, which is also what the details pane selects
// (the deletion of a rejected draft is logged without its item, which is gone: its id comes from the row itself)
const itemOf = c => c.item_id ?? (c.table === 'items' ? c.row : ['item_tags', 'todos', 'schedules', 'recurrences', 'alerts', 'occurrences', 'waits'].includes(c.table) ? (c.row_data ?? c.before ?? {}).item_id : null);
// a drag in Todo or in the tag list renumbers many rows: those moves are about the order, not about each row
const isMove = c => c.op === 'update' && (c.table === 'todos' || c.table === 'tags') && Object.keys(c.diff ?? {}).every(k => k === 'position');
const isRename = c => c.table === 'item_tags' && c.op === 'update';   // a tag's new name, carried to an item: about the tag
export const subjectKey = c => (isRename(c) ? `tag:${c.diff?.tag?.[1] ?? c.row.split('|')[1]}` : isMove(c) ? `order:${c.table}` : itemOf(c) != null ? String(itemOf(c))
  : (({ contacts: 'contact:', tags: 'tag:', glossary: 'term:', chains: 'chain:' })[c.table] ?? c.table + ':') + c.row);
const ref = key => { const i = key.indexOf(':'); return i < 0 ? ['item', key] : [key.slice(0, i), key.slice(i + 1)]; };
const contact = id => S.data.contacts.find(c => String(c.id) === String(id));
const imageOf = cs => { for (const c of [...cs].reverse()) { const d = c.after ?? c.before ?? c.row_data; if (d) return d; } return {}; };
// a subject that still exists opens in the details pane (its key is the row's data-id)
export function openable(key) {
  const [kind, id] = ref(key);
  return kind === 'item' ? !!S.itemMap[id] : kind === 'tag' ? !!S.tagMap[id] : kind === 'contact' ? !!contact(id) : kind === 'term' ? S.data.glossary.some(g => g.term === id) : false;
}
// its icon and its "what" cell: an item as in Schedule, the others by name with what they are below
export function subjectIcon(key) {
  const [kind, id] = ref(key), it = S.itemMap[id];
  if (kind === 'item') return it?.type === 'commitment' ? kindIcon(it.kind) : refIcon('todo');
  if (kind === 'order') return refIcon(id === 'tags' ? 'tag' : 'todo');
  return refIcon(kind === 'contact' ? (contact(id)?.kind ?? 'person') : kind);
}
export function subjectCell(key, cs = []) {
  const [kind, id] = ref(key), img = imageOf(cs);
  if (kind === 'item') return S.itemMap[id] ? whatCell(S.itemMap[id]) : `<span class="ttl">${h(cs.find(c => c.item)?.item ?? `#${id} ${cs.map(c => c.table === 'items' && (c.row_data ?? c.before)?.title).find(Boolean) ?? ''}`)}</span><div class="sub">Deleted</div>`;
  if (kind === 'tag') { const t = S.tagMap[id]; return `<span class="ttl">${h(t?.label ?? id)}</span><div class="sub">Tag${t?.summary ? ' · ' + h(t.summary) : t ? '' : ' · deleted'}</div>`; }
  if (kind === 'contact') {
    const c = contact(id) ?? img, org = c.org_id ? contact(c.org_id) : null;
    return `<span class="ttl">${h(c.name ?? '#' + id)}</span><div class="sub">${c.kind === 'org' ? 'Organisation' : 'Person'}${org ? ' at ' + h(org.name) : ''}${contact(id) ? '' : ' · deleted'}</div>`;
  }
  if (kind === 'term') { const g = S.data.glossary.find(x => x.term === id) ?? img; return `<span class="ttl">${h(id)}</span><div class="sub">Glossary${g.meaning ? ' · ' + h(g.meaning) : ''}</div>`; }
  if (kind === 'order') return `<span class="ttl">${id === 'tags' ? 'Tag order' : 'Your to-do order'}</span>`;
  if (kind === 'chain') { const live = S.data.chains.some(c => String(c.id) === id); return `<span class="ttl">${h(live ? chainLabel(Number(id)).name : img.name ?? 'Chain')}</span><div class="sub">Chain${live ? '' : ' · ended'}</div>`; }
  return `<span class="ttl">${h(key)}</span>`;
}
// its name in plain text, for toasts and chips: "#14 Interview", "Tax"
export function subjectName(key, cs = []) {
  const [kind, id] = ref(key), img = imageOf(cs);
  if (kind === 'item') return `#${id} ${S.itemMap[id]?.title ?? img.title ?? ''}`.trim();
  if (kind === 'contact') return (contact(id) ?? img).name ?? `#${id}`;
  if (kind === 'chain') return S.data.chains.some(c => String(c.id) === id) ? chainLabel(Number(id)).name : img.name ?? 'Chain';
  if (kind === 'order') return id === 'tags' ? 'Tag order' : 'Your to-do order';
  return id;
}
// words a filter can find
export const subjectText = (key, cs = []) => subjectCell(key, cs).replace(/<[^>]+>/g, ' ');

// ── values ──
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LABEL = {
  title: 'Title', summary: 'Summary', state: 'Status', notes: 'Notes', type: 'List', kind: 'Type', at_date: 'Date', at_time: 'Time',
  end_date: 'Ends', end_time: 'End time', tz: 'Time zone', certainty: 'Day', unit: 'Repeats', every: 'Every', until_date: 'Until',
  contact_id: 'Who', since: 'Since', follow_up_on: 'Follow up', ended_on: 'Ended', note: 'Note', label: 'Label', color: 'Colour',
  archived: 'Archived', name: 'Name', org_id: 'Organisation', meaning: 'Meaning', tag: 'Tag', term: 'Term',
};
const UNIT = { day: 'days', weekday: 'weekdays', week: 'weeks', month: 'months', year: 'years' };
const every = r => `every ${r.every > 1 ? r.every + ' ' : ''}${h(UNIT[r.unit] ?? r.unit).replace(/s$/, r.every > 1 ? 's' : '')}`;
// a schedule's day and times: "Thu 21 Jan 14:30–15:30"
const whenOf = d => (d.at_date ? `${d.certainty === 'window' ? 'one day in ' : ''}${val('at_date', d.at_date)}${d.at_time ? ` ${h(d.at_time)}` : ''}${d.end_date ? ` – ${val('end_date', d.end_date)}${d.end_time ? ` ${h(d.end_time)}` : ''}` : d.end_time ? '–' + h(d.end_time) : ''}` : 'not known yet');
function val(k, v, table) {
  if (v == null || v === '') return '—';
  if (DAY.test(v)) return h(short(v, true));
  if (k === 'state') return h(ST_LABEL[v] ?? v);
  if (k === 'kind' && table === 'contacts') return v === 'org' ? 'Organisation' : 'Person';
  if (k === 'kind') return h(KIND[v]?.[0] ?? v);
  if (k === 'certainty') return v === 'window' ? 'Within a range' : 'Fixed';
  if (k === 'type') return v === 'todo' ? 'To-do' : 'Scheduled';
  if (k === 'unit') return h(UNIT[v] ?? v);
  if (k === 'archived') return v ? 'Yes' : 'No';
  if (k === 'color') return `<span class="dot" style="background:${h(v)}"></span> ${h(v)}`;
  if (k === 'contact_id' || k === 'org_id') return h(contact(v)?.name ?? 'a contact deleted since');
  const s = String(v);
  return s.length > 240 ? `<details class="long"><summary>${h(s.slice(0, 236))}… <u>more</u></summary>${h(s)}</details>` : h(s);
}
// a line: label, words, the changes it stands for; lineHtml draws it (tail: e.g. a button at its end)
// (cols: of those changes only these fields)
const line = (k, v, seqs, cls = '', cols) => ({ k, v, seqs, cls, cols });
export const lineHtml = (l, tail = '') => `<div class="cl${l.cls ? ' ' + l.cls : ''}">${l.k ? `<span class="cl-k">${l.k}</span>` : ''}<span class="cl-v">${l.v}</span>${tail}</div>`;
const was = (k, [a, b], table) => `<span class="old">${val(k, a, table)}</span> → <span class="new">${val(k, b, table)}</span>`;
const SKIP = new Set(['id', 'item_id', 'closed_at', 'position', 'draft', 'chain_id', 'chain_pos', 'own_alerts']);
const fields = c => Object.entries(c.diff ?? {}).filter(([k]) => !SKIP.has(k));
// a time the source states in another zone, and what it is at home: "09:00 New York (15:00 here)"
const away = d => d?.at_date && d.at_time && d.tz && d.tz !== S.data.home_tz;
function atHome(d) {
  if (!away(d)) return '';
  const at = inZone(d.at_date, d.at_time, d.tz, S.data.home_tz);
  return at ? ` ${h(d.tz.split('/').pop().replaceAll('_', ' '))} <b>= ${at.date === d.at_date ? '' : short(at.date) + ' '}${at.time} here</b>` : '';
}
const tagChip = (key, add) => { const t = S.tagMap[key]; return `<span class="chip ${add ? 'add' : 'gone'}">${tagDot(t)}${add ? '+' : '−'}${h(t?.label ?? key)}</span>`; };

// "Tax return, after Text the tax office": a chain by name, and where in it the item stands
function chainPlace(itemId, chainId, then) {
  const steps = chainSteps(chainId), k = steps.findIndex(s => s.id === itemId);
  if (!steps.length) return 'a chain';
  const near = then ? '' : k > 0 ? `after ${steps[k - 1].title}` : k === 0 && steps[1] ? `before ${steps[1].title}` : '';
  return `<b>${h(chainLabel(chainId).name)}</b>${near ? ` <span class="sub">${h(near)}</span>` : ''}`;
}

// ── lines ──
// the changes of one subject (oldest first) as lines; each line knows the changes it stands for (seqs), so one line can be undone
// (whole: that can't be undone on its own, being part of creating the item or of turning a to-do into a scheduled item)
export function changeLines(cs) {
  // what it is and when first, whatever was written last
  const rank = c => ({ items: 0, schedules: 1, recurrences: 2, occurrences: 3 })[c.table] ?? 4;
  // a row changed in several steps of one save (taking back several writes): from first to last
  const one = new Map();
  cs = cs.flatMap(c => {
    const key = `${c.save}|${c.table}|${c.row}`, was = c.op === 'update' && c.diff && !c.seqs && one.get(key);
    if (c.op !== 'update' || !c.diff || c.seqs) return [c];
    if (!was) { const x = { ...c, diff: { ...c.diff }, steps: [c.seq] }; one.set(key, x); return [x]; }
    const [first, last] = was.seq < c.seq ? [was.diff, c.diff] : [c.diff, was.diff];
    was.diff = Object.fromEntries([...new Set([...Object.keys(first), ...Object.keys(last)])].map(k => [k, [(first[k] ?? last[k])[0], (last[k] ?? first[k])[1]]]).filter(([, [x, y]]) => x !== y));
    was.steps.push(c.seq); return [];
  });
  cs = [...cs].sort((a, b) => rank(a) - rank(b) || a.seq - b.seq);
  const made = cs.some(c => c.table === 'items' && (c.op === 'insert' || c.diff?.type));
  const back = cs[0]?.revert && !cs.some(c => c.table === 'items' && c.op === 'delete') ? [line('', '<b>Reverted</b>', [])] : [];
  return [...back, ...lines(cs)].map(l => ({ ...l, whole: made && l.seqs.some(s => ['items', 'todos', 'schedules'].includes(cs.find(c => (c.seqs ?? [c.seq]).includes(s)).table)) }));
}
function lines(cs) {
  const out = [], created = cs.some(c => c.table === 'items' && c.op === 'insert');
  const tags = [], moved = [], bells = [];
  for (const c of cs) {
    const d = c.row_data ?? {}, seq = c.seqs ?? [c.seq], ins = c.op === 'insert', del = c.op === 'delete', cls = c.undone ? 'undone' : '';
    const diffs = () => fields(c).forEach(([k, ab]) => out.push(line(LABEL[k] ?? h(k), was(k, ab, c.table), seq, cls, [k])));
    if (c.diff?.own_alerts) bells.push(c);
    switch (c.table) {
      case 'alerts': bells.push(c); break;
      case 'items':
        if (ins) { out.push(line('', `Created${d.draft ? ' as a draft' : ''}`, seq, cls)); if (d.state && d.state !== 'open') out.push(line('Status', `<b>${val('state', d.state)}</b>`, seq, cls)); if (d.notes) out.push(line('Notes', val('notes', d.notes), seq, cls)); }
        else if (del) out.push(line('', d.draft ? 'Draft rejected' : 'Deleted', seq, cls));
        else {
          if (c.diff?.draft && !c.diff.draft[1]) out.push(line('', 'Draft accepted', seq, cls));
          const ends = CLOSED.includes(c.diff?.state?.[1]) && S.itemMap[c.item_id]?.unit;
          if (ends) out.push(line('All dates', `<b class="fu-due">The whole series ends</b>: ${val('state', c.diff.state[1])}`, seq, cls, ['state']));
          fields(c).filter(([k]) => !(ends && k === 'state')).forEach(([k, ab]) => out.push(line(LABEL[k] ?? h(k), was(k, ab, c.table), seq, cls, [k])));
        }
        break;
      case 'item_tags':
        if (ins || del) tags.push(c);
        break;
      case 'todos':
        if (ins && !created) out.push(line('', 'Added to your to-dos', seq, cls));
        else if (!ins && !del) moved.push(c);
        break;
      case 'schedules':
        if (ins) {
          out.push(line('Date', `${whenOf(d)}${atHome(d)} · ${val('kind', d.kind)}`, seq, cls));
          if (d.chain_id != null) out.push(line('Chain', chainPlace(c.item_id, d.chain_id, !c.seqs), seq, cls));   // where it stands now is not where it stood then
        }
        else if (del) out.push(line('', d.at_date ? 'Date removed' : 'Off the Schedule', seq, cls));
        else {
          const ch = c.diff?.chain_id;
          if (!ch && c.diff?.chain_pos) out.push(line('Chain', `Moved in its chain${c.seqs ? `, now ${chainPlace(c.item_id, (c.after ?? c.before).chain_id)}` : ''}`, seq, cls, ['chain_pos']));
          if (['at_date', 'at_time', 'tz'].some(k => c.diff?.[k]) && c.after && away(c.after)) out.push(line('Now', `${short(c.after.at_date)} ${h(c.after.at_time)}${atHome(c.after)}`, [], cls));
          if (c.at_home && !c.after) { const [day, time] = c.at_home.split(' '); out.push(line('Now', `<b>${short(day, true)} ${h(time)} here</b>`, [], cls)); }
          if (ch) out.push(line('Chain', ch[1] == null ? 'Left its chain' : `${ch[0] == null ? 'Joined' : 'Moved to'} ${chainPlace(c.item_id, ch[1], !c.seqs)}`, seq, cls, ['chain_id']));
          // a moved appointment: day and times in one line, not one each
          const when = c.before && c.after && ['at_date', 'at_time', 'end_date', 'end_time', 'certainty'].filter(k => c.diff?.[k]);
          if (when?.length > 1) out.push(line('Date', `<span class="old">${whenOf(c.before)}</span> → <span class="new">${whenOf(c.after)}</span>`, seq, cls, when));
          fields(c).filter(([k]) => !(when?.length > 1 && when.includes(k))).forEach(([k, ab]) => out.push(line(LABEL[k] ?? h(k), was(k, ab, c.table), seq, cls, [k])));
          const it = S.itemMap[c.item_id];
          if (c.diff?.at_date && it?.unit && !cs.some(x => x.table === 'recurrences')) out.push(line('Repeats', `${every(it)}, all its dates move`, [], cls));
        }
        break;
      case 'recurrences':
        if (ins) out.push(line('Repeats', `${every(d)}${d.until_date ? ' until ' + val('until_date', d.until_date) : ''}`, seq, cls));
        else if (del) out.push(line('Repeats', 'No longer repeats', seq, cls));
        else {
          const r = c.after ?? { ...S.data.items.find(i => i.id === c.item_id) }, at = n => ({ unit: c.diff?.unit?.[n] ?? r.unit, every: c.diff?.every?.[n] ?? r.every });
          if (c.diff?.unit || c.diff?.every) out.push(line('Repeats', `<span class="old">${every(at(0))}</span> → <span class="new">${every(at(1))}</span>`, seq, cls, ['unit', 'every']));
          fields(c).filter(([k]) => k !== 'unit' && k !== 'every').forEach(([k, ab]) => out.push(line(LABEL[k] ?? h(k), was(k, ab, c.table), seq, cls, [k])));
        }
        break;
      case 'occurrences':
        {
          const day = d.on_date ?? c.row?.split('|')[1], to = ins ? d.moved_date : c.diff?.moved_date?.[1], at = ins ? d.moved_time : c.diff?.moved_time?.[1], say = [];
          if (del) say.push('back to how the series has it');
          if (ins ? d.state !== 'open' : c.diff?.state) say.push(ins ? val('state', d.state) : was('state', c.diff.state));
          if (to || at) say.push(`moved to ${to && to !== day ? short(to, true) : ''}${at ? ` ${h(at)}` : ''}`);
          else if (c.diff?.moved_date) say.push('moved back');
          out.push(line(h(short(day)), say.join(' · '), seq, cls));
        }
        break;
      case 'waits':
        if (ins) out.push(line('Waiting', `on <b>${val('contact_id', d.contact_id)}</b> · follow up ${val('follow_up_on', d.follow_up_on)}${d.note ? ` · ${val('note', d.note)}` : ''}`, seq, cls));
        else if (del) out.push(line('Waiting', 'Wait removed', seq, cls));
        else if (c.diff?.ended_on && c.diff.ended_on[0] == null) out.push(line('Waiting', `${cs.some(x => x.save === c.save && x.table === 'items' && x.diff?.state?.[1] === 'dropped') ? 'Stopped waiting' : cs.some(x => x.save === c.save && x.table === 'items' && x.diff?.state?.[1] === 'done') ? 'No longer waiting' : 'They answered'} (${val('contact_id', (c.after ?? c.before ?? {}).contact_id ?? c.contact_id ?? null)})`, seq, cls));
        else if (c.diff?.follow_up_on && Object.keys(c.diff).length === 1 && localDay(c.at) >= c.diff.follow_up_on[0]) out.push(line('Waiting', `Chased, again on ${val('follow_up_on', c.diff.follow_up_on[1])}`, seq, cls));
        else if (c.diff?.ended_on && c.diff.ended_on[1] == null) out.push(line('Waiting', `again on <b>${val('contact_id', (c.after ?? c.before ?? {}).contact_id ?? c.contact_id ?? null)}</b>`, seq, cls));
        else diffs();
        break;
      case 'tags':
        if (ins) out.push(line('', 'Added', seq, cls));
        else if (del) out.push(line('', 'Deleted', seq, cls));
        else if (!fields(c).length && c.diff?.position) moved.push(c);
        else diffs();
        break;
      case 'chains':
        if (ins) out.push(line('', 'Chain started', seq, cls));
        else if (del) out.push(line('', 'Chain ended (fewer than two steps)', seq, cls));
        else diffs();
        break;
      default:   // contacts, glossary and anything new
        if (ins) out.push(line('', `Added${c.table === 'glossary' && d.meaning ? ': ' + h(d.meaning) : c.table === 'contacts' && d.summary ? ': ' + h(d.summary) : ''}`, seq, cls));
        else if (del) out.push(line('', 'Deleted', seq, cls));
        else diffs();
    }
  }
  if (tags.length) out.push(line('Tags', `<span class="tags">${tags.map(c => tagChip((c.row_data ?? {}).tag ?? c.row.split('|')[1], c.op === 'insert')).join('')}</span>`, tags.flatMap(c => c.seqs ?? [c.seq]), tags.every(c => c.undone) ? 'undone' : ''));
  if (bells.length) {   // its own alerts, with the switch from the usual ones and back
    const on = bells.filter(c => c.table === 'alerts').map(c => `<span class="chip ${c.op === 'insert' ? 'add' : 'gone'}">${c.op === 'insert' ? '+' : '−'}${h(alertWords(Number(c.row.split('|')[1]), !!S.itemMap[itemOf(c)]?.at_time))}</span>`);
    const own = bells.findLast(c => c.diff?.own_alerts)?.diff.own_alerts[1], only = own === 1 || (created && !!on.length);
    out.push(line('Alerts', own === 0 ? 'as usual' : on.length ? `<span class="tags">${on.join('')}</span>${only ? ' <span class="sub">instead of the usual one</span>' : ''}` : 'none', [...new Set(bells.flatMap(c => c.seqs ?? [c.seq]))], bells.every(c => c.undone) ? 'undone' : '', ['own_alerts']));
  }
  if (moved.length) {
    // what moved, by name: "Moved Call grandma, Fix bike brakes and 3 more"
    const names = moved.map(c => (c.table === 'tags' ? c.row : S.itemMap[c.row]?.title ?? '#' + c.row));
    const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
    const pos = c => c.diff?.position ?? [0, 0], one = `Place ${pos(moved[0]).join(' → ')} in ${moved[0].table === 'tags' ? 'the tag order' : 'your to-do order'}`;
    // one row dragged past the others: without it, their order is as it was
    const order = n => moved.map((_, k) => k).sort((a, b) => pos(moved[a])[n] - pos(moved[b])[n]), a = order(0), b = order(1);
    const far = moved.length < 2 ? undefined : [b[0], b.at(-1)].find(x => a.filter(k => k !== x).join() === b.filter(k => k !== x).join());
    const drag = far !== undefined ? `Moved ${h(names[far])} ${pos(moved[far])[1] < pos(moved[far])[0] ? 'up' : 'down'}` : null;
    const swap = moved.length === 2 && moved.every(c => c.op === 'update') && Math.abs(pos(moved[0])[1] - pos(moved[0])[0]) === Math.abs(pos(moved[1])[1] - pos(moved[1])[0]) ? `${h(names[0])} and ${h(names[1])} changed places` : null;
    out.push(line('', swap ?? drag ?? (moved.length === 1 ? one : `Moved ${h(list)}`), moved.flatMap(c => c.seqs ?? [c.seq]), moved.every(c => c.undone) ? 'undone' : ''));
  }
  return out;
}
export const linesHtml = cs => changeLines(cs).map(l => lineHtml(l)).join('');
// the words of some lines, for the filter field
export const linesText = cs => changeLines(cs).map(l => `${l.k} ${l.v}`.replace(/<[^>]+>/g, ' ')).join(' ');

// changes grouped by subject, keeping the order they come in: [{ key, changes }]
export function bySubject(cs) {
  const m = new Map();
  for (const c of cs) { const k = subjectKey(c); if (!m.has(k)) m.set(k, []); m.get(k).push(c); }
  return [...m].map(([key, changes]) => ({ key, changes }));
}

// who made a change, as a small badge (an agent's in the drafts' purple; pending: not reviewed yet)
export const WHO = { web: 'You', agent: 'Agent', system: 'System' };
export const whoBadge = (actor, pending) => `<span class="who who-${h(actor)}${pending ? ' pending' : ''}" title="${pending ? 'An agent wrote this; not reviewed yet' : actor === 'system' ? 'The server itself (upgrades)' : actor === 'agent' ? 'An agent wrote this (via MCP)' : 'You, in this app'}">${WHO[actor] ?? h(actor)}</span>`;

// the details pane's history of one subject: its last writes, newest first, one row each; then a link to all of them
export function historyCard(cs, key) {
  const saves = new Map();
  for (const c of cs) { if (!saves.has(c.save)) saves.set(c.save, []); saves.get(c.save).push(c); }
  const pend = new Set(S.data.pending.map(p => p.seq));
  return `<section class="card list-card">${[...saves.values()].map(g => `<div class="lrow hist"><span class="ldate">${h(short(localDay(g[0].at)))}<span class="sub">${localTime(g[0].at)}</span></span>
    <span class="ltext">${whoBadge(g[0].actor, g.some(c => pend.has(c.seq)))}${linesHtml(g)}</span></div>`).join('')}
    <div class="lrow"><button type="button" class="btn-link" data-history="${h(key)}">All changes in Changes →</button></div></section>`;
}

// the details pane's purple box: an agent's changes to what it shows, not reviewed yet, with Accept / Revert
export const agentNotice = lines => `<div class="notice"><div class="notice-text">Changed by an agent, not yet reviewed:${lines}</div><span class="acts"><button class="btn good" data-pacc>Accept</button><button class="btn bad" data-prev>Revert</button></span></div>`;
