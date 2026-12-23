// State menu of a status pill: Done / Waiting / Dropped / Open (a series date: Done / Dropped / Open).
// Missed is never set: it shows for open items whose date passed.
import { S, api, load, toast, fail, short } from './core.js';
import { addDays, days, h as esc } from './util.js';
import { CAL } from './datefield.js';
import { menu, closeMenus, stIcon, ST_LABEL } from './ui.js';
import { pane } from './pane.js';
import { openWaitDialog } from './wait.js';
import { thenNext } from './steps.js';

// the pane shows this item, or another one it may concern (the same chain)
const follow = id => (pane.sel === id ? pane.refresh() : pane.catchUp());
export function openStatusMenu(pill) {
  const [id, date, cur] = pill.dataset.status.split('|');
  const opts = (date ? ['done', 'dropped', 'open'] : ['done', 'waiting', 'dropped', 'open']).filter(o => cur !== 'missed' || o !== 'open');   // it is open, that is why it counts as missed
  const late = date ? (S.missed?.get(Number(id)) ?? []).map(i => i.series_date) : [];
  // put off: from its day, or from today if that has passed
  const item = S.itemMap[id], row = pill.closest('tr.row')?.dataset, day = row?.date, from = day > S.data.today ? day : S.data.today;
  const move = day && item?.at_date && item.certainty !== 'window' && ['open', 'missed'].includes(cur) && (date || !item.unit);
  const name = item && (item.title.length > 28 ? item.title.slice(0, 26).trimEnd() + '…' : item.title);
  const html = (date ? '<div class="menu-h" title="A repeating item: this changes only this date">↻ This date</div>' : '') +
    opts.map(o => `<button class="st-${o}${o === cur ? ' cur' : ''}" data-set="${o}">${stIcon(o)}<span>${ST_LABEL[o]}</span></button>`).join('')
  // a series with several dates left open: the older ones in one go; someone to chase: chased now, again in a week
    + (cur === 'missed' && late.length > 1 ? `<div class="menu-h" title="Every past date still open">All ${late.length} missed</div>${['done', 'dropped'].map(o => `<button class="st-${o}" data-all="${o}">${stIcon(o)}<span>${ST_LABEL[o]}</span></button>`).join('')}` : '')
    + (move ? `<div class="menu-h" title="${esc(`From ${short(from, true)}`)}">Move to</div><div class="menu-row">${(day < from ? [0, 1, 7] : [1, 2, 7]).map(n => `<button data-move="${n}" title="${short(addDays(from, n), true)}">${n === 0 ? 'Today' : short(addDays(from, n), true)}</button>`).join('')}<label title="Another day">${CAL}<input type="date" aria-label="Another day" value="${from}"></label></div>` : '')
    + (cur === 'waiting' ? `<div class="menu-h">Chased them?</div>${[3, 7].map(n => `<button data-chased="${n}"><span>Again in ${n} d</span></button>`).join('')}` : '');
  const m = menu(pill, { cls: 'status', html, key: pill.dataset.status });
  const moveTo = async to => {
    if (!to || to === day) return;
    const by = days(to, day), occ = date && S.data.occurrences.find(o => String(o.item_id) === id && o.on_date === date);
    const { save } = date ? await api('/api/occurrences', { item_id: id, on_date: date, date: addDays(occ?.moved_date ?? date, by) })
      : await api(`/api/items/${id}`, { schedule: { at_date: addDays(item.at_date, by) } }, 'PATCH');
    await load(); toast(`${name}: ${short(to, true)}`, save); follow(id);
  };
  const other = m?.querySelector('input[type=date]');
  other?.addEventListener('click', () => { try { other.showPicker(); } catch { /* opens by itself */ } });
  other?.addEventListener('change', () => { const to = other.value; closeMenus(); moveTo(to).catch(fail); });
  m?.addEventListener('click', async e => {
    const b = e.target.closest('[data-set], [data-all], [data-chased], [data-move]'); if (!b) return;
    const st = b.dataset.set; closeMenus();
    if (st === cur && st !== 'waiting') return;
    try {
      if (b.dataset.all) {
        const { save } = await api('/api/occurrences', { item_id: id, on_date: late, state: b.dataset.all });
        await load(); toast(`${late.length} dates: ${ST_LABEL[b.dataset.all]}`, save); return follow(id);
      }
      if (b.dataset.move) {
        return await moveTo(addDays(from, Number(b.dataset.move)));
      }
      if (b.dataset.chased) {
        const on = addDays(S.data.today, Number(b.dataset.chased)), { save } = await api('/api/waits', { item_id: id, follow_up_on: on });
        await load(); toast(`Follow up again ${short(on, true)}${item && !item.unit && item.kind !== 'result' && item.at_date >= S.data.today && item.at_date < on ? `, after its own day (${short(item.at_date)})` : ''}`, save); return follow(id);
      }
      const it = S.itemMap[id];
      if (!date && st === 'waiting') {
        if (it.state !== 'open') { await api(`/api/items/${id}`, { state: 'open' }, 'PATCH'); await load(); }
        return openWaitDialog(id);
      }
      const res = await thenNext(() => (date ? api('/api/occurrences', { item_id: id, on_date: date, state: st === 'open' ? null : st })
        : st === 'open' && it?.wait_id && it.state === 'open' ? api('/api/waits/end', { item_id: id })
        : api(`/api/items/${encodeURIComponent(id)}`, { state: st }, 'PATCH')));
      toast(`${name}${date ? `, ${short(date)}` : ''}: ${st === 'open' && !date && it?.wait_id ? 'no longer waiting' : ST_LABEL[st].toLowerCase()}`, res.save);
      follow(id);
    } catch (err) { fail(err); }
  });
}
