// Search: every item, tag, contact and glossary term, typos ok (the field in the bar replaces the tab while it has words).
// The same list as everywhere: open items first come as they match best, closed ones greyed.
import { h, everyShort } from '../util.js';
import { S, CLOSED, api, short } from '../core.js';
import { whatCell, kindIcon, refIcon, listTable, statusPill, shownState, tags, stIcon, ST_LABEL } from '../ui.js';

// a hit opens in the details pane: an item by its id, the others by their reference ('tag:Tax')
const isItem = x => x.type === 'commitment' || x.type === 'todo';
const key = x => isItem(x) ? x.id : ({ tag: `tag:${x.label}`, contact: `contact:${x.id}`, glossary: `term:${x.term}` })[x.type];
const TYPE = { tag: 'Tag', contact: 'Contact', glossary: 'Glossary' };

export async function search() {
  const r = await api(`/api/search?q=${encodeURIComponent(S.q)}&closed=1`);
  const row = x => {
    const it = isItem(x) ? S.itemMap[x.id] ?? x : null;
    const when = !it ? TYPE[x.type] : it.at_date ? `<b class="sel-text">${short(it.day ?? it.local.date, true)}</b>${it.local.time || it.unit ? `<div class="sub when">${[[it.local.time, it.local.end_time].filter(Boolean).join('–') + (it.local.end_date && it.local.end_time < it.local.time ? '<sup>+1</sup>' : ''), it.unit && `↻ ${everyShort(it)}`].filter(Boolean).join(' · ')}</div>` : ''}` : it.type === 'todo' ? 'To-do' : it.closed_day ? `<b class="sel-text">${short(it.closed_day, true)}</b>` : it.needs_date ? 'Needs a date' : it.wait_id && it.state === 'open' ? `<b class="sel-text">${short(it.wait_follow_up_on, true)}</b><div class="sub when">follow up</div>` : 'Later step';
    return {
      cls: [it?.draft && 'draft', it && CLOSED.includes(it.state) && 'past'].filter(Boolean).join(' '), attrs: ` data-id="${h(key(x))}"`,
      cells: `<td class="c-kind">${it ? (it.kind ? kindIcon(it.kind) : refIcon('todo')) : refIcon({ contact: x.kind, glossary: 'term' }[x.type] ?? x.type)}</td>
        <td class="c-date">${when}</td>
        <td class="what">${it ? whatCell(it) : `<span class="ttl">${h(x.title ?? x.name)}</span>${x.summary ? `<div class="sub">${h(x.summary)}</div>` : ''}`}</td>
        <td class="c-tags">${it ? tags(it.tags) : ''}</td>
        <td class="c-status">${!it ? '' : it.unit ? `<span class="stpill st-${it.state}" title="The whole series">${stIcon(it.state)}<span>${ST_LABEL[it.state]}</span></span>` : statusPill(it.id, shownState(it) === 'open' && it.at_date && (it.local.end_date ?? it.local.date) < S.data.today ? 'missed' : shownState(it))}</td>`,
    };
  };
  return listTable({
    cols: 'search', cls: 'found', groups: [{ rows: r.hits.map(row) }], labelled: true, empty: `No hits.${r.did_you_mean?.length ? ` Did you mean ${r.did_you_mean.map(w => `<button class="btn-link" data-searchfor="${h(w)}">${h(w)}</button>`).join(', ')}?` : ''}`,
    head: '<th colspan="2">Date</th><th data-grip>What</th><th class="c-tags">Tags</th><th class="c-status">Status</th>',
    lead: r.expanded_terms.length ? `<div class="list-lead">Also searched: ${h(r.expanded_terms.join('; '))}</div>` : '',
  });
}
