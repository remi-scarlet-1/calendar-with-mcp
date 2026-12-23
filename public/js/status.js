// State menu of a status pill: Done / Waiting / Dropped / Open (a series date: Done / Dropped / Open).
// Missed is never set: it shows for open items whose date passed.
import { S, api, load, toast, fail, short } from './core.js';
import { addDays } from './util.js';
import { menu, closeMenus, stIcon, ST_LABEL } from './ui.js';
import { pane } from './pane.js';
import { openWaitDialog } from './wait.js';
import { thenNext } from './steps.js';

export function openStatusMenu(pill) {
  const [id, date, cur] = pill.dataset.status.split('|');
  const opts = date ? ['done', 'dropped', 'open'] : ['done', 'waiting', 'dropped', 'open'];
  const late = date ? (S.missed?.get(Number(id)) ?? []).map(i => i.series_date) : [];
  const html = (date ? '<div class="menu-h" title="A repeating item: this changes only this date">↻ This date</div>' : '') +
    opts.map(o => `<button class="st-${o}${o === cur ? ' cur' : ''}" data-set="${o}">${stIcon(o)}<span>${ST_LABEL[o]}</span></button>`).join('')
  // a series with several dates left open: the older ones in one go; someone to chase: chased now, again in a week
    + (cur === 'missed' && late.length > 1 ? `<div class="menu-h" title="Every past date still open">All ${late.length} missed</div>${['done', 'dropped'].map(o => `<button class="st-${o}" data-all="${o}">${stIcon(o)}<span>${ST_LABEL[o]}</span></button>`).join('')}` : '')
    + (cur === 'waiting' ? `<div class="menu-h">Chased them?</div>${[3, 7].map(n => `<button data-chased="${n}"><span>Again in ${n} d</span></button>`).join('')}` : '');
  const m = menu(pill, { html, key: pill.dataset.status });
  m?.addEventListener('click', async e => {
    const b = e.target.closest('[data-set], [data-all], [data-chased]'); if (!b) return;
    const st = b.dataset.set; closeMenus();
    if (st === cur && st !== 'waiting') return;
    try {
      if (b.dataset.all) {
        const { save } = await api('/api/occurrences', { item_id: id, on_date: late, state: b.dataset.all });
        await load(); toast(`${late.length} dates: ${ST_LABEL[b.dataset.all]}`, save); if (pane.sel === id) pane.refresh(); return;
      }
      if (b.dataset.chased) {
        const on = addDays(S.data.today, Number(b.dataset.chased)), { save } = await api('/api/waits', { item_id: id, follow_up_on: on });
        await load(); toast(`Follow up again ${short(on, true)}`, save); if (pane.sel === id) pane.refresh(); return;
      }
      const it = S.itemMap[id];
      if (!date && st === 'waiting') {
        if (it.state !== 'open') { await api(`/api/items/${id}`, { state: 'open' }, 'PATCH'); await load(); }
        return openWaitDialog(id);
      }
      const res = await thenNext(() => (date ? api('/api/occurrences', { item_id: id, on_date: date, state: st === 'open' ? null : st })
        : st === 'open' && it?.wait_id && it.state === 'open' ? api('/api/waits/end', { item_id: id })
        : api(`/api/items/${encodeURIComponent(id)}`, { state: st }, 'PATCH')));
      toast(`${date ? short(date) + ': ' : ''}${st === 'open' && !date && it?.wait_id ? 'Stopped waiting' : ST_LABEL[st]}`, res.save);
      if (pane.sel === id) pane.refresh();
    } catch (err) { fail(err); }
  });
}
