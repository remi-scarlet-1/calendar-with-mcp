// To-dos: the user's own tasks, in their own order. The same list as Schedule, as one card without a label: drag a row by
// its grip to reorder it (saved as their order). Every finished one closes the list under "Done", newest first,
// greyed like Schedule's past rows ("Jump to done" in the bar glides there). The status pill sets the state.
import { h } from '../util.js';
import { S, CLOSED, api, toast } from '../core.js';
import { tagOk, textOk, stateOk, noMatch, searchAllRow } from '../filters.js';
import { whatCell, tags, statusPill, shownState, listTable, sortable, regroup, grip, glideToEl, topPill } from '../ui.js';

export async function todos() {
  const { todos } = await api('/api/todos');
  const item = i => S.itemMap[i.id] ?? i;
  const rows = todos.filter(i => tagOk(i) && textOk(i) && stateOk(shownState(item(i))));
  const dragOk = !S.tags.size && !S.f.states.size && !S.f.q;   // reorder only the full list, never a filtered part of it
  const row = (i, { drag = false, past = false } = {}) => ({
    cls: [item(i).draft && 'draft', drag && 'sortable', past && 'past'].filter(Boolean).join(' '),
    attrs: ` data-id="${h(i.id)}"`,
    cells: `<td class="c-grip">${drag ? grip() : ''}</td>
      <td class="what">${whatCell(item(i))}</td>
      <td class="c-tags">${tags(i.tags)}</td>
      <td class="c-status">${statusPill(i.id, past ? i.state : shownState(item(i)))}</td>`,
  });
  // whom to chase today comes first; it keeps its place in the order for afterwards
  const chase = i => { const it = item(i); return it.state === 'open' && it.wait_id && it.wait_follow_up_on <= S.data.today; };
  const due = rows.filter(chase);
  const groups = [{ label: 'Follow up', rows: due.map(i => row(i)) }, { ...(due.length ? { label: 'To do' } : {}), rows: rows.filter(i => !chase(i)).map(i => row(i, { drag: dragOk })) }];
  // finished: newest first; no grip, they keep no order
  const done = S.data.items.filter(i => i.type === 'todo' && CLOSED.includes(i.state) && tagOk(i) && textOk(i) && stateOk(i.state))
    .sort((a, b) => (b.closed_at ?? '').localeCompare(a.closed_at ?? ''));
  groups.push({ label: 'Done', key: 'done', rows: done.map(i => row(i, { past: true })) });
  return listTable({
    cols: 'todos', cls: `todos${dragOk ? ' can-drag' : ''}`, groups, empty: noMatch('No open to-dos.'), foot: searchAllRow(),
    head: '<th colspan="2" data-grip>What</th><th class="c-tags">Tags</th><th class="c-status">Status</th>',
  }) + topPill('Back to the top of your to-dos');
}

// the rows dragged, in their new order; those under "Follow up" stay behind the one they followed
function saveOrder(rows) {
  const ids = rows.map(r => Number(r.dataset.id)), before = S.data.items.filter(i => i.type === 'todo' && i.state === 'open').sort((a, b) => a.position - b.position).map(i => i.id);
  before.forEach((id, k) => { if (!ids.includes(id)) ids.splice(ids.indexOf(before[k - 1]) + 1, 0, id); });
  return api('/api/todos/order', { ids });
}
sortable('table.todos.can-drag tr.row.sortable', saveOrder, regroup);
document.addEventListener('click', e => {
  if (!e.target.closest('[data-jump-done]')) return;
  const g = document.querySelector('#view tr.group[data-group="done"]');
  if (g) glideToEl(g); else toast('Nothing done yet');
});
