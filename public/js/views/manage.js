// Tags & contacts: the reference lists, one at a time (the switch in the bar). Same list as Schedule and Todo; a row
// opens in the details pane to edit (refs.js), New adds one.
//   Tags      in their order (drag by the grip; menus and pickers follow it), with how many items use each and a
//             status pill to archive; archived ones are greyed like past rows.
//   Contacts  who you wait on: each organisation as a card with its people under it, then people on their own;
//             how many items wait on each, and the next follow-up.
//   Glossary  abbreviations search expands, with their tag.
import { h } from '../util.js';
import { S, api, load, toast, fail, short } from '../core.js';
import { wordsOk, setOk, noMatch, nFilters } from '../filters.js';
import { pane } from '../pane.js';
import { listTable, sortable, regroup, grip, tags, tagDot, refIcon, stIcon, menu, closeMenus } from '../ui.js';

const CLOSED = ['done', 'dropped'];

// an agent's change to it that waits in Review
const toReview = (tbl, row) => (S.data.pending.some(p => p.item_id == null && p.tbl === tbl && String(p.row) === String(row)) ? '<span class="mark-review" title="Changed by an agent, to review">●</span>' : '');

export async function manage() {
  return { tags: tagList, contacts: contactList, glossary: glossaryList }[S.f.ref]();
}

function tagList() {
  const dragOk = !nFilters();   // reorder only the full list
  const uses = label => S.data.items.filter(i => (i.tags ?? []).includes(label));
  const rows = S.data.tags.filter(t => setOk(S.f.tagst, t.archived ? 'archived' : 'active') && wordsOk(`${t.label} ${t.summary ?? ''}`)).map(t => {
    const all = uses(t.label), open = all.filter(i => !CLOSED.includes(i.state));
    // how many are open on each list; each count leads there, filtered to the tag
    const n = { agenda: open.filter(i => i.type !== 'todo').length, todos: open.filter(i => i.type === 'todo').length };
    const link = (tab, word, name) => (n[tab] ? `<span class="nowrap"><button class="btn-link" data-showtag="${h(t.label)}" data-tab="${tab}" title="Show them in ${name}">${n[tab]} ${word}</button></span>` : '');
    return {
      cls: [t.archived && 'past', dragOk && 'sortable'].filter(Boolean).join(' '),
      attrs: ` data-id="tag:${h(t.label)}" data-tag="${h(t.label)}"`,
      cells: `<td class="c-grip">${dragOk ? grip() : ''}</td>
        <td class="what"><span class="ttl">${tagDot(t)}${h(t.label)}</span>${toReview('tags', t.label)}${t.summary ? `<div class="sub">${h(t.summary)}</div>` : ''}</td>
        <td class="c-uses">${all.length ? `${[link('agenda', 'scheduled', 'Schedule'), link('todos', n.todos > 1 ? 'to-dos' : 'to-do', 'Todo')].filter(Boolean).join(' ') || '<span class="sub">none open</span>'}<div class="sub">${all.length} in all</div>` : '<span class="sub">not used</span>'}</td>
        <td class="c-status"><button class="stpill st-${t.archived ? 'dropped' : 'open'}" data-menu data-tagstate="${h(t.label)}" title="${t.archived ? 'Archived' : 'Active'}. Click to change">${stIcon(t.archived ? 'dropped' : 'open')}<span>${t.archived ? 'Archived' : 'Active'}</span></button></td>`,
    };
  });
  return listTable({
    cols: 'tags', cls: `taglist${dragOk ? ' can-drag' : ''}`, groups: [{ rows }],
    empty: noMatch('No tags yet. Add one with New tag.'),
    head: '<th colspan="2">Tag</th><th class="c-uses">Items</th><th class="c-status">Status</th>',
  });
}

function contactList() {
  const t = S.data.today, c = S.data.contacts;
  // the open items waiting on a contact, and the earliest follow-up among them
  const waits = id => S.data.items.filter(i => i.state === 'open' && i.wait_id && i.wait_contact_id === id);
  const row = (x, member) => {
    const w = waits(x.id), fu = w.map(i => i.wait_follow_up_on).sort()[0];
    return {
      cls: member ? 'member' : '',
      attrs: ` data-id="contact:${x.id}"`,
      cells: `<td class="c-kind">${refIcon(x.kind)}</td>
        <td class="what"><span class="ttl">${h(x.name)}</span>${toReview('contacts', x.id)}${x.summary ? `<div class="sub">${h(x.summary)}</div>` : ''}</td>
        <td class="c-waits">${w.length ? `<b>${w.length} waiting</b><div class="sub${fu <= t ? ' fu-due' : ''}">follow up ${fu <= t ? (fu === t ? 'today' : 'overdue') : short(fu)}</div>` : '<span class="sub none">—</span>'}</td>`,
    };
  };
  const ok = x => setOk(S.f.ckinds, x.kind) && wordsOk(`${x.name} ${x.summary ?? ''} ${c.find(o => o.id === x.org_id)?.name ?? ''}`);
  const byName = (a, b) => a.name.localeCompare(b.name);
  // each organisation, its people under it; then everyone without one
  const groups = c.filter(o => o.kind === 'org').sort(byName).map(o => ({ rows: [o, ...c.filter(p => p.org_id === o.id).sort(byName)].filter(ok).map(x => row(x, x !== o)) }));
  const loose = c.filter(p => p.kind === 'person' && !p.org_id).sort(byName).filter(ok);
  if (loose.length) groups.push({ label: 'Not in an organisation', key: 'loose', rows: loose.map(x => row(x)) });
  return listTable({
    cols: 'contacts', cls: 'contacts', groups,
    empty: noMatch('No contacts yet. They are who you wait on: add one here, or when you set an item to Waiting.'),
    head: '<th colspan="2">Who</th><th class="c-waits">Waiting on them</th>',
  });
}

function glossaryList() {
  const rows = S.data.glossary.filter(g => wordsOk(`${g.term} ${g.meaning} ${g.tag ?? ''}`)).map(g => ({
    attrs: ` data-id="term:${h(g.term)}"`,
    cells: `<td class="c-term"><span class="ttl">${h(g.term)}</span>${toReview('glossary', g.term)}</td><td class="what">${h(g.meaning)}</td><td class="c-tags">${tags(g.tag ? [g.tag] : [])}</td>`,
  }));
  return listTable({
    cols: 'glossary', cls: 'glossary', groups: [{ rows }],
    empty: noMatch('No glossary terms yet. A term is an abbreviation search expands: “DMV” then also finds what spells it out.'),
    head: '<th>Term</th><th data-grip>Meaning</th><th class="c-tags">Tag</th>',
  });
}

// drag a tag by its grip to reorder; the server numbers them 1..n
sortable('table.taglist.can-drag tr.row.sortable', rows => api('/api/tags/order', { labels: rows.map(r => r.dataset.tag) }), regroup);

document.addEventListener('click', async e => {
  if (S.tab !== 'manage') return;
  // a tag's count: its items in Schedule or Todo, filtered to that tag
  const show = e.target.closest('[data-showtag]');
  if (show && show.closest('#view')) {
    e.stopPropagation();
    S.tags = new Set([show.dataset.showtag]); localStorage.tags = JSON.stringify([show.dataset.showtag]); S.f.q = '';
    return document.querySelector(`#tabs [data-tab="${show.dataset.tab}"]`).click();
  }
  // a tag's status pill: Active / Archived
  const pill = e.target.closest('[data-tagstate]');
  if (pill) {
    e.stopPropagation();
    const label = pill.dataset.tagstate, cur = S.tagMap[label]?.archived ? 1 : 0;
    const m = menu(pill, { key: 'tagstate:' + label, html: [[0, 'open', 'Active'], [1, 'dropped', 'Archived']].map(([v, st, l]) => `<button class="st-${st}${v === cur ? ' cur' : ''}" data-archive="${v}">${stIcon(st)}<span>${l}</span></button>`).join('') });
    m?.addEventListener('click', async ev => {
      const b = ev.target.closest('[data-archive]'); if (!b) return;
      closeMenus();
      if (Number(b.dataset.archive) === cur) return;
      try { await api('/api/ref/tags', { label, original: label, archived: Number(b.dataset.archive) }); toast(cur ? 'Active again' : 'Archived: kept on its items, gone from the pickers'); await load(); pane.catchUp(); }
      catch (err) { fail(err); }
    });
  }
}, true);
