// Control bar above a list: filter menus on the left, the filter field, then what the list offers on the right
// (Schedule: the chain chip while one chain is shown; Todo: Jump to done; Review: Accept all / Revert all; Changes: the
// chip of the one thing shown; Tags & contacts: which list, and New) and New item.
// Also the predicates the list views filter with.
import { $, h, I, phoneMedia, plain, german } from './util.js';
import { S, refilter, render } from './core.js';
import { menu, newButton, kindIcon, KIND, stIcon, ST_LABEL, tagDot, refIcon } from './ui.js';
import { pane } from './pane.js';
import { filterChain, chainLabel } from './chains.js';
import { WHO, subjectName } from './history.js';

const LIST_TABS = ['agenda', 'todos', 'review', 'changes', 'manage', 'settings'];
const STATE_OPTS = { agenda: ['open', 'missed', 'waiting', 'done', 'dropped'], todos: ['open', 'waiting', 'done', 'dropped'] };
const REF_LISTS = { tags: ['Tags', 'tag', 'New tag'], contacts: ['Contacts', 'contact', 'New contact'], glossary: ['Glossary', 'term', 'New term'] };

// ── predicates ──
// the filters that apply to the tab shown
export function nFilters() {
  const f = S.f, q = f.q ? 1 : 0;
  if (S.tab === 'review') return S.tags.size + q;
  if (S.tab === 'changes') return f.who.size + f.area.size + S.tags.size + q + (f.subject != null ? 1 : 0);
  if (S.tab === 'settings') return q;
  if (S.tab === 'manage') return q + (f.ref === 'tags' ? f.tagst.size : f.ref === 'contacts' ? f.ckinds.size : 0);
  return S.tags.size + f.kinds.size + f.states.size + q + (f.chain != null && S.tab === 'agenda' ? 1 : 0);
}
export const chainOk = i => S.f.chain == null || S.itemMap[i.id]?.chain_id === S.f.chain;
export const tagOk = i => !S.tags.size || (i.tags ?? []).some(t => S.tags.has(t));
export const stateOk = st => !S.f.states.size || S.f.states.has(st);
export const kindOk = k => !S.f.kinds.size || S.f.kinds.has(k);
// every word of the filter field is somewhere in the text (a list that is not about items passes its own)
// (accents and umlauts don't matter: "uber" and "ueber" both find "über")
export const wordsOk = text => { if (!S.f.q) return true; const a = plain(text), b = german(text); return S.f.q.split(/\s+/).every(w => a.includes(plain(w)) || b.includes(german(w))); };
export const textOk = i => {
  if (!S.f.q) return true;
  const it = S.itemMap[i.id] ?? i;
  return wordsOk([it.title, it.summary, it.notes, it.wait_id && it.state === 'open' ? it.wait_contact : '', '#' + i.id, it.chain_id != null ? S.data.chains.find(c => c.id === it.chain_id)?.name : '', ...(it.tags ?? i.tags ?? []).map(k => S.tagMap[k]?.label ?? k)].join(' '));
};
export const setOk = (set, v) => !set.size || set.has(v);
// list footers shared by the list views
export const searchAllRow = () => (S.f.q ? `<div class="list-foot"><button class="btn-link" data-searchall>Search all items for “${h(S.f.q)}” (Enter) →</button></div>` : '');
export const noMatch = what => (nFilters() ? 'Nothing matches these filters. <button class="btn-link" data-clear>Clear filters</button>' : what);

// ── the bar ──
const dropdown = (kind, label, n) => `<button class="btn btn-field btn-ctl${n ? ' on' : ''}" data-menu="${kind}">${label}<span class="count">${n || ''}</span>${I.caret}</button>`;
const tagsMenu = () => dropdown('tags', S.tags.size === 1 ? `<span class="one">${h([...S.tags][0])}</span>` : 'Tags', S.tags.size === 1 ? '' : S.tags.size).replace('btn-ctl"', `btn-ctl${S.tags.size ? ' on' : ''}"`);   // one tag: by name, as it applies to every tab
const filterField = () => `<label class="search">${I.search}<input id="fq" type="search" value="${h(S.f.q)}" placeholder="Filter this list…" autocomplete="off"><kbd>/</kbd><button type="button" class="search-clear" data-clear ${nFilters() ? '' : 'hidden'} title="Clear all filters">Clear filters</button></label>`;
// the right end of each tab's bar
const tail = {
  agenda: () => (S.f.chain != null ? chainChip() : '') + newButton(),
  todos: () => '<button class="btn btn-field btn-ctl" data-jump-done title="Jump down to the done to-dos">Jump to done</button>' + newButton(),
  // the counts are those of the rows shown (the view sets them once drawn)
  review: () => `<button class="btn btn-field btn-ctl good" data-acceptall title="Accept every change listed (A accepts the selected row)" disabled>Accept all<span class="count"></span></button>
    <button class="btn btn-field btn-ctl bad" data-revertall title="Undo every change listed (R reverts the selected row)" disabled>Revert all</button>`,
  changes: () => (S.f.subject != null ? subjectChip() : ''),
  manage: () => { const [, kind, label] = REF_LISTS[S.f.ref]; return newButton(kind, label); },
  settings: () => newButton('token', 'New token'),
};
const head = {
  agenda: () => dropdown('type', 'Type', S.f.kinds.size) + dropdown('status', 'Status', S.f.states.size) + tagsMenu(),
  todos: () => dropdown('status', 'Status', S.f.states.size) + tagsMenu(),
  review: () => tagsMenu(),
  changes: () => dropdown('who', 'Who', S.f.who.size) + dropdown('area', 'What', S.f.area.size) + tagsMenu(),
  // which list (with how many rows each has), then that list's own filter
  manage: () => `<div class="seg btn-ctl" role="tablist">${Object.entries(REF_LISTS).map(([k, [label]]) =>
      `<button data-reflist="${k}" aria-pressed="${S.f.ref === k}">${label}<span class="n">${(k === 'tags' ? S.data.tags : k === 'contacts' ? S.data.contacts : S.data.glossary).length}</span></button>`).join('')}</div>` +
    (S.f.ref === 'tags' ? dropdown('tagst', 'Status', S.f.tagst.size) : S.f.ref === 'contacts' ? dropdown('ckind', 'Kind', S.f.ckinds.size) : ''),
  settings: () => '',
};
export function renderCtl() {
  const bar = $('#ctl'), tab = S.q ? 'search' : S.tab;
  const refocus = document.activeElement?.id === 'fq';
  bar.hidden = !(LIST_TABS.includes(tab) || tab === 'search');
  if (bar.hidden) { bar.innerHTML = ''; return; }
  bar.innerHTML = tab === 'search'
    ? `<label class="search wide">${I.search}<input id="fq" type="search" value="${h(S.q)}" placeholder="Search all items (typos ok)…" autocomplete="off"></label>
       <button class="btn btn-field btn-ctl" data-back>Back to list</button><span class="grow"></span>${newButton()}`
    : `${head[tab]()}
       ${filterField()}
       ${tail[tab]()}`;
  if (refocus) { const f = $('#fq'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
}

// the chain being shown, as a chip that undoes it
function chainChip() {
  const { name, tag } = chainLabel(S.f.chain);
  return `<button class="btn btn-field btn-ctl on" data-unchain title="Show all items again (Esc)">${tag ? tagDot(tag) : ''}<span>${h(name)}</span>${I.x}</button>`;
}
// Changes about one thing only, as a chip that undoes it
function subjectChip() {
  return `<button class="btn btn-field btn-ctl on" data-unsubject title="Show all changes again (Esc)"><span>Only ${h(subjectName(S.f.subject))}</span>${I.x}</button>`;
}

// the filter menus: a checklist each. Per menu: its set, and its options [value, label html, class]
const MENUS = {
  type: { set: () => S.f.kinds, opts: () => Object.keys(KIND).map(k => [k, `${kindIcon(k, true)}<span>${KIND[k][0]}</span>`]) },
  status: { set: () => S.f.states, opts: () => (STATE_OPTS[S.tab] ?? []).map(st => [st, `${stIcon(st)}<span>${ST_LABEL[st]}</span>`, 'st-' + st]) },
  tags: { set: () => S.tags, opts: () => S.data.tags.filter(t => !t.archived || S.tags.has(t.label) || S.data.items.some(i => i.state === 'open' && i.tags?.includes(t.label))).map(t => [t.label, `${tagDot(t)}${h(t.label)}`]), saved: () => { localStorage.tags = JSON.stringify([...S.tags]); } },
  who: { set: () => S.f.who, opts: () => Object.entries(WHO).map(([k, v]) => [k, `<span class="who who-${k}">${v}</span>`]) },
  area: { set: () => S.f.area, opts: () => [['item', 'Items', 'todo'], ['tag', 'Tags'], ['contact', 'Contacts', 'person'], ['term', 'Glossary'], ['chain', 'Chains']].map(([k, v, icon]) => [k, `${refIcon(icon ?? k, true)}<span>${v}</span>`]) },
  tagst: { set: () => S.f.tagst, opts: () => [['active', 'Active'], ['archived', 'Archived']] },
  ckind: { set: () => S.f.ckinds, opts: () => [['person', 'People', 'person'], ['org', 'Organisations', 'org']].map(([k, v, icon]) => [k, `${refIcon(icon, true)}<span>${v}</span>`]) },
};
const option = (key, [val, label, cls = ''], on) => `<button data-pick="${key}" data-val="${h(val)}" class="${cls}${on ? ' cur' : ''}"><span class="ck">${on ? '✓' : ''}</span>${label}</button>`;
const EMPTY_MENU = { tags: 'No tags yet. Add them under Tags & contacts.' };
const menuHtml = key => MENUS[key].opts().map(o => option(key, o, MENUS[key].set().has(o[0]))).join('') || `<div class="menu-empty">${h(EMPTY_MENU[key] ?? 'Nothing to filter by yet.')}</div>`;
const toggle = (set, v) => (set.has(v) ? set.delete(v) : set.add(v));
const searchAll = q => { S.q = q; S.f.q = ''; return refilter(); };
export function clearFilters() {
  const f = S.f;
  for (const set of [S.tags, f.kinds, f.states, f.who, f.area, f.tagst, f.ckinds]) set.clear();
  f.q = ''; f.subject = null; MENUS.tags.saved();
  if (f.chain != null) return filterChain(null);
  return refilter();
}

document.addEventListener('click', e => {
  const opt = e.target.closest('.menu.check button[data-pick]');
  if (opt) {
    const m = MENUS[opt.dataset.pick];
    toggle(m.set(), opt.dataset.val); m.saved?.();
    const box = opt.closest('.menu'), had = document.activeElement === opt;
    box.innerHTML = menuHtml(opt.dataset.pick);
    if (had) box.querySelector(`[data-val="${CSS.escape(opt.dataset.val)}"]`)?.focus();
    return refilter();
  }
  const b = e.target.closest('#ctl button, [data-new], [data-searchall], [data-searchfor], [data-clear]'); if (!b) return;
  const d = b.dataset;
  if (d.menu) return menu(b, { cls: 'check', html: menuHtml(d.menu), key: d.menu });
  if (d.new !== undefined) return pane.create(d.new);
  if (d.clear !== undefined) return clearFilters();
  if (d.unchain !== undefined) return filterChain(null);
  if (d.unsubject !== undefined) { S.f.subject = null; return refilter(); }
  if (d.reflist) { S.f.ref = localStorage.ref = d.reflist; S.f.q = ''; return refilter(); }
  if (d.back !== undefined) { S.q = ''; return refilter(); }
  if (d.searchfor !== undefined) return searchAll(d.searchfor);
  if (d.searchall !== undefined) return searchAll(S.f.q);
});
document.addEventListener('input', e => {
  if (e.target.id !== 'fq') return;
  const v = e.target.value.trim();
  clearTimeout(S.qt);
  S.qt = setTimeout(() => {
    if (S.q) { S.q = v; return v ? render() : refilter(); }   // search view; emptying it goes back to the list
    S.f.q = v; $('#ctl [data-clear]').hidden = !nFilters(); render.go = 'now'; render();
  }, 150);
});
document.addEventListener('keydown', e => {
  if (e.target.id === 'fq') {
    const v = e.target.value.trim();
    if (e.key === 'Enter' && !S.q && v) { clearTimeout(S.qt); searchAll(v); if (phoneMedia.matches) e.target.blur(); }   // also right after typing, before the filter caught up
    if (e.key === 'Escape') { e.target.value = ''; e.target.dispatchEvent(new Event('input', { bubbles: true })); e.target.blur(); }
    return;
  }
  if (e.target.closest?.('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
  const calm = !document.querySelector('dialog[open], .menu');
  if (e.key === 'Escape' && S.f.chain != null && calm) filterChain(null);
  if (e.key === 'Escape' && S.tab === 'changes' && S.f.subject != null && calm) { S.f.subject = null; refilter(); }
  if (e.key === '/') { e.preventDefault(); $('#fq')?.focus(); }
  if (e.key === 'n' || e.key === 'N') { e.preventDefault(); pane.create(S.tab === 'manage' ? REF_LISTS[S.f.ref][1] : S.tab === 'settings' ? 'token' : ''); }
  if (e.key === 't' || e.key === 'T') { e.preventDefault(); $('#tabs [data-tab="agenda"]').click(); }   // Schedule, at this week
});
