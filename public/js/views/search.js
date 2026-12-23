// Search: every item, tag, contact and glossary term, typos ok (the field in the bar replaces the tab while it has words).
import { h } from '../util.js';
import { S, api } from '../core.js';
import { whatCell } from '../ui.js';

// a hit opens in the details pane: an item by its id, the others by their reference ('tag:Tax')
const key = x => ({ item: x.id, tag: `tag:${x.label}`, contact: `contact:${x.id}`, glossary: `term:${x.term}` })[x.type];
const TYPE = { item: 'Item', tag: 'Tag', contact: 'Contact', glossary: 'Glossary' };

export async function search() {
  const r = await api(`/api/search?q=${encodeURIComponent(S.q)}&closed=1`);
  return `<p class="sub">${r.expanded_terms.length ? 'Expanded: ' + h(r.expanded_terms.join('; ')) : ''}</p>
    <table class="data"><tbody>${r.hits.map(x => `<tr class="row${x.draft ? ' draft' : ''}" data-id="${h(key(x))}">
      <td style="width:80px" class="sub">${TYPE[x.type]}</td><td class="what">${x.type === 'item' ? whatCell(x) : `<b>${h(x.title ?? x.name)}</b><div class="sub">${h(x.summary)}</div>`}</td>
      <td style="width:150px">${h(x.when ?? '')}</td><td style="width:220px" class="sub">${h(x.matched.join(', '))}</td></tr>`).join('')
      || `<tr><td class="sub">No hits.${r.did_you_mean?.length ? ' Did you mean: ' + h(r.did_you_mean.join(', ')) : ''}</td></tr>`}</tbody></table>`;
}
