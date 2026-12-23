// State menu of a status pill: Done / Waiting / Dropped / Open (a series date: Done / Dropped / Open).
// Missed is never set: it shows for open items whose date passed.
import { S, api, load, toast, fail, short } from './core.js';
import { addDays, days, h as esc } from './util.js';
import { CAL } from './datefield.js';
import { menu, closeMenus, oneTap, stIcon, ST_LABEL } from './ui.js';
import { pane } from './pane.js';
import { openWaitDialog } from './wait.js';
import { thenNext } from './steps.js';
import { chainSteps } from './chains.js';

// the pane shows this item, or another one it may concern (the same chain)
const follow = id => (pane.sel === id ? pane.refresh() : pane.catchUp());
export function openStatusMenu(pill) {
  const [id, date, cur] = pill.dataset.status.split('|');
  const opts = (date ? ['done', 'dropped', 'open'] : ['done', 'waiting', 'dropped', 'open']).filter(o => cur !== 'missed' || o !== 'open');   // it is open, that is why it counts as missed
  const late = date ? (S.missed?.get(Number(id)) ?? []).map(i => i.series_date) : [];
  // put off: from its day, or from today if that has passed or it has none
  const item = S.itemMap[id], row = pill.closest('tr.row')?.dataset, day = row?.date, from = day > S.data.today ? day : S.data.today;
  const live = ['open', 'missed', 'waiting'].includes(cur), move = day && item?.at_date && live && (date || !item.unit), range = item?.certainty === 'window';
  const undated = live && item && !item.at_date, todo = item?.type === 'todo';   // a later step or a to-do: give it its date from here
  const steps = item?.chain_id != null ? chainSteps(item.chain_id) : [], after = steps.slice(steps.findIndex(s => s.id === item?.id) + 1).filter(s => s.state === 'open');
  const gone = cur === 'dropped' && !date ? steps.slice(steps.findIndex(s => s.id === item?.id) + 1).filter(s => s.state === 'dropped') : [];   // dropped along with it, perhaps: back together
  const name = item && (item.title.length > 28 ? item.title.slice(0, 26).trimEnd() + '…' : item.title);
  const html = (date ? '<div class="menu-h" title="A repeating item: this changes only this date">↻ This date</div>' : '') +
    opts.map(o => `<button class="st-${o}${o === cur ? ' cur' : ''}" data-set="${o}">${stIcon(o)}<span>${o === 'open' && cur === 'waiting' ? 'No longer waiting' : ST_LABEL[o]}</span></button>`).join('')
    + (after.length && live ? `<button class="st-dropped" data-rest title="${esc(after.map(s => s.title).join(', '))}">${stIcon('dropped')}<span>Drop, with the ${after.length} after it</span></button>` : '')
    + (gone.length ? `<button class="st-open" data-rest="open" title="${esc(gone.map(s => s.title).join(', '))}">${stIcon('open')}<span>Open, with the ${gone.length} after it</span></button>` : '')
  // a series with several dates left open: the older ones in one go; someone to chase: chased now, again in a week
    + (cur === 'missed' && late.length > 1 ? `<div class="menu-h" title="Every past date still open">All ${late.length} missed</div>${['done', 'dropped'].map(o => `<button class="st-${o}" data-all="${o}">${stIcon(o)}<span>${ST_LABEL[o]}</span></button>`).join('')}` : '')
    + (move || undated ? `<div class="menu-h">${todo ? 'To the Schedule, on' : undated ? 'Set a date' : range ? 'Move the range' : 'Move to'}</div><div class="menu-row">${range
      ? [7, 14, 28].map(n => `<button data-shift="${n}" title="It then starts ${short(addDays(item.at_date, n), true)}">+${n / 7} w</button>`).join('')
      : (undated || day < from ? [0, 1, 7] : [1, 2, 7]).map(n => `<button data-move="${n}" title="${short(addDays(from, n), true)}">${n === 0 ? 'Today' : short(addDays(from, n), true)}</button>`).join('')}<label title="${range ? 'Another first day' : 'Another day'}">${CAL}<input type="date" aria-label="Another day" value="${range ? item.at_date : from}"></label></div>` : '')
    + (cur === 'waiting' ? `<div class="menu-h">Chased them?</div>${[3, 7].map(n => `<button data-chased="${n}"><span>Again in ${n} d</span></button>`).join('')}` : '');
  const m = menu(pill, { cls: 'status', html, key: pill.dataset.status });
  const moveTo = async to => {
    if (!to || to === (range ? item.at_date : day)) return;
    const by = undated ? 0 : days(to, range ? item.at_date : day), occ = date && S.data.occurrences.find(o => String(o.item_id) === id && o.on_date === date);
    await (undated ? api(`/api/items/${id}`, todo ? { seen: { type: 'todo' }, type: 'commitment', schedule: { kind: 'aim', at_date: to } } : { schedule: { at_date: to } }, 'PATCH') : date ? api('/api/occurrences', { item_id: id, on_date: date, date: addDays(occ?.moved_date ?? date, by) })
      : api(`/api/items/${id}`, { schedule: { at_date: addDays(item.at_date, by), ...(item.certainty === 'window' ? { end_date: addDays(item.end_date, by) } : {}) } }, 'PATCH'));
    await load(); toast(`${name}: ${range ? 'from ' : ''}${short(to, true)}`); follow(id);
  };
  const other = m?.querySelector('input[type=date]');
  other?.addEventListener('click', () => { try { other.showPicker(); } catch { /* opens by itself */ } });
  other?.addEventListener('change', () => { const to = other.value; closeMenus(); moveTo(to).catch(fail); });
  m?.addEventListener('click', async e => {
    const b = e.target.closest('[data-set], [data-all], [data-chased], [data-move], [data-shift], [data-rest]'); if (!b) return;
    const st = b.dataset.set; closeMenus(); oneTap(e);
    if (st === cur && st !== 'waiting') return;
    try {
      if (b.dataset.all) {
        await api('/api/occurrences', { item_id: id, on_date: late, state: b.dataset.all });
        await load(); toast(`${late.length} dates: ${ST_LABEL[b.dataset.all]}`); return follow(id);
      }
      if (b.dataset.rest === 'open') { await api(`/api/chains/${item.chain_id}/reopen`, { from: Number(id) }); await load(); toast(`${name}: open again, with ${gone.length} more`); return follow(id); }
      if (b.dataset.rest !== undefined) { await api(`/api/chains/${item.chain_id}/drop`, { from: Number(id) }); await load(); toast(`${name}: dropped, with ${after.length} more`); return follow(id); }
      if (b.dataset.move) return await moveTo(addDays(from, Number(b.dataset.move)));
      if (b.dataset.shift) return await moveTo(addDays(item.at_date, Number(b.dataset.shift)));
      if (b.dataset.chased) {
        const on = addDays(S.data.today, Number(b.dataset.chased));
        await api('/api/waits', { item_id: id, wait_id: item?.wait_id, follow_up_on: on });
        await load(); toast(`Follow up again ${short(on, true)}${item && !item.unit && item.kind !== 'result' && item.at_date >= S.data.today && item.at_date < on ? `, after its own day (${short(item.at_date)})` : ''}`); return follow(id);
      }
      const it = S.itemMap[id];
      if (!date && st === 'waiting') {
        return openWaitDialog(id);
      }
      await thenNext(() => (date ? api('/api/occurrences', { item_id: id, on_date: date, state: st === 'open' ? null : st })
        : st === 'open' && it?.wait_id && it.state === 'open' ? api('/api/waits/end', { item_id: id })
        : api(`/api/items/${encodeURIComponent(id)}`, { state: st }, 'PATCH')));
      toast(`${name}${date ? `, ${short(date)}` : ''}: ${st === 'open' && !date && it?.wait_id ? 'no longer waiting' : ST_LABEL[st].toLowerCase()}`);
      follow(id);
    } catch (err) { fail(err); }
  });
}
