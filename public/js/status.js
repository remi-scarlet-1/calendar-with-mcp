// State menu of a status pill: Done / Waiting / Dropped / Open (a series date: Done / Dropped / Open).
// Missed is never set: it shows for open items whose date passed.
import { S, api, load, toast, fail, short } from './core.js';
import { menu, closeMenus, stIcon, ST_LABEL } from './ui.js';
import { pane } from './pane.js';
import { openWaitDialog } from './wait.js';
import { thenNext } from './steps.js';

export function openStatusMenu(pill) {
  const [id, date, cur] = pill.dataset.status.split('|');
  const opts = date ? ['done', 'dropped', 'open'] : ['done', 'waiting', 'dropped', 'open'];
  const html = (date ? '<div class="menu-h" title="A repeating item: this changes only this date">↻ This date</div>' : '') +
    opts.map(o => `<button class="st-${o}${o === cur ? ' cur' : ''}" data-set="${o}">${stIcon(o)}<span>${ST_LABEL[o]}</span></button>`).join('');
  const m = menu(pill, { html, key: pill.dataset.status });
  m?.addEventListener('click', async e => {
    const b = e.target.closest('[data-set]'); if (!b) return;
    const st = b.dataset.set; closeMenus();
    if (st === cur) return;
    try {
      const it = S.itemMap[id];
      if (!date && st === 'waiting') {
        if (it.state !== 'open') { await api(`/api/items/${id}`, { state: 'open' }, 'PATCH'); await load(); }
        return openWaitDialog(id);
      }
      await thenNext(() => (date ? api('/api/occurrences', { item_id: id, on_date: date, state: st === 'open' ? null : st })
        : st === 'open' && it?.wait_id && it.state === 'open' ? api('/api/waits/end', { item_id: id })
        : api(`/api/items/${encodeURIComponent(id)}`, { state: st }, 'PATCH')));
      toast(`${date ? short(date) + ': ' : ''}${st === 'open' && !date && it?.wait_id ? 'Stopped waiting' : ST_LABEL[st]}`);
      if (pane.sel === id) pane.refresh();
    } catch (err) { fail(err); }
  });
}
