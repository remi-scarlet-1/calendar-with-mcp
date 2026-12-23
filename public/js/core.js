// App state, server calls, and the render loop. Every module reads state from S and redraws via render().
import { $, h, fmtShort } from './util.js';
import { renderCtl } from './filters.js';
import { views } from './views/index.js';
import { afterRender } from './columns.js';
import { markSel, pane } from './pane.js';

export const S = {
  tab: ['agenda', 'todos', 'review', 'changes', 'manage', 'settings'].includes(localStorage.tab) ? localStorage.tab : 'agenda',   // a tab that no longer exists (Done, Processes) falls back to Schedule
  q: '',                                            // non-empty: the search view replaces the tab
  pastWeeks: 8,                                     // Schedule: how many weeks back (Show earlier weeks adds more)
  tags: new Set(JSON.parse(localStorage.tags || '[]')),
  f: { q: '', kinds: new Set(), states: new Set(), chain: null,   // list filters (chain: Schedule, the id of one chain)
       who: new Set(), area: new Set(), subject: null,              // Changes: by whom, about what kind of thing, about one thing ('14', 'tag:Tax')
       ref: ['tags', 'contacts', 'glossary'].includes(localStorage.ref) ? localStorage.ref : 'tags',   // Tags & contacts: which list
       tagst: new Set(), ckinds: new Set() },                       // ... its filters: active / archived tags, people / organisations
  data: null, tagMap: {}, itemMap: {}, pendingBy: {},
};
export const CLOSED = ['done', 'dropped'];

// what the user can take back, newest last: the saves of this tab, each with the action (a press or a key) it came from
let action = 0, decided = false;                                    // decided: the last thing was accepting or reverting in Review
const undoable = [];
for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { action++; }, true);

const inWords = msg => (S.data ? msg.replace(/\b\d{4}-\d{2}-\d{2}\b/g, d => short(d, true)).replace(/\(#(\d+)\)/g, (m, id) => (S.itemMap[id] ? `(#${id} ${S.itemMap[id].title})` : m)) : msg);   // days as everywhere else
export async function api(path, body, method) {
  const of = action, r = await fetch(path, body === undefined ? {} : { method: method ?? 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (body !== undefined && r.ok && /^\/api\/(reviews|drafts)\//.test(path)) { undoable.length = 0; decided = true; }   // Undo after it must not take back something older
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw Object.assign(new Error(inWords(j.error ?? `HTTP ${r.status}`)), { theirs: j.theirs, stale: j.stale });
  const save = Number(r.headers.get('x-save')); if (save && !/^\/api\/(reviews|drafts)\//.test(path)) decided = !undoable.push({ save, of, at: Date.now() });
  return j;
}
// the last n saves belong to one action, though it took several presses (a tag made in a form, then the form)
export function joinUndo(n) { const of = undoable.at(-1)?.of; for (const u of undoable.slice(-n)) u.of = of; }
// says what happened; if something was saved just now, it offers to take that back
const justNow = () => { const u = undoable.at(-1); if (!u || u.told || Date.now() - u.at > 4000) return false; return (u.told = true); };
export function toast(msg, { undo = justNow() } = {}) {
  const t = $('#toast'); t.innerHTML = `<span>${h(msg)}</span>`; t.hidden = false;
  if (undo) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Undo', title: 'Ctrl + Z' });
    b.onclick = undoLast;
    t.append(b);
  }
  // never over the buttons of the save bar
  t.style.bottom = ''; const bar = $('#pane-body .ed-foot')?.getBoundingClientRect(), r = t.getBoundingClientRect();
  if (bar?.height && !(pane.sel === null) && r.left < bar.right && r.right > bar.left && r.top < bar.bottom && r.bottom > bar.top) t.style.bottom = `${innerHeight - bar.top + 8}px`;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), undo ? 8000 : msg.length > 60 ? 6000 : 2500);
}
// takes back the last action: all it saved, together. Again: the one before it.
export async function undoLast() {
  $('#toast').hidden = true;
  if ($('#ed')?.dataset.dirty) return toast('Save or discard what you typed first', { undo: false });
  const last = undoable.at(-1); if (!last) return toast(decided ? 'What you decide in Review cannot be undone' : 'Nothing to undo', { undo: false });
  const saves = undoable.splice(undoable.findIndex(u => u.of === last.of)).map(u => u.save);
  try {
    const { what } = await api('/api/undo', { saves }); await load();
    // what it had created is gone, from the details pane too
    const [kind, id] = /^\w+:/.test(pane.sel ?? '') ? pane.sel.split(/:(.*)/) : ['item', pane.sel];
    const there = { item: () => S.itemMap[id], tag: () => S.tagMap[id], contact: () => S.data.contacts.some(c => String(c.id) === id), term: () => S.data.glossary.some(g => g.term === id) }[kind];
    if (pane.sel != null && !pane.isNew(pane.sel) && there && !there()) pane.deselect({ force: true }); else pane.refresh();
    toast(what ? `Undone: ${what.length > 40 ? what.slice(0, 38).trimEnd() + '…' : what}` : 'Undone', { undo: false });
  } catch (err) { fail(err); }
}
// every failed action is reported the same way
export const fail = err => toast(err.message ?? String(err), { undo: false });
// short date relative to the server's today
export const short = (d, weekday) => fmtShort(d, S.data.today, weekday);

export async function load() {
  S.data = await api('/api/state');
  S.tagMap = Object.fromEntries(S.data.tags.map(t => [t.label, t]));
  for (const t of [...S.tags]) if (!S.tagMap[t]) S.tags.delete(t);   // a filter on a tag that no longer exists (renamed)
  S.itemMap = Object.fromEntries(S.data.items.map(i => [i.id, i]));
  S.pendingBy = {};
  for (const p of S.data.pending) (S.pendingBy[p.item_id ?? p.tbl] ??= []).push(p.seq);
  $('#nreview').textContent = new Set(S.data.pending.map(p => p.item_id ?? `${p.tbl}:${p.row}`)).size || '';   // things to review (Review's rows), not single changes
  // to-dos waiting on someone whose day to be chased has come: they are not on the Schedule, so the tab says so
  $('#ntodos').textContent = S.data.items.filter(i => i.type === 'todo' && i.state === 'open' && i.wait_id && i.wait_follow_up_on <= S.data.today).length || '';
  renderCtl();
  await render();
}
export async function render() {
  const tab = S.q ? 'search' : S.tab;
  document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === S.tab && !S.q));
  const view = $('#view');
  // redrawing the same tab (after a save, a reorder, a filter) keeps the list where it was scrolled to
  const keep = tab === render.tab ? (view.querySelector('.list-scroll')?.scrollTop ?? 0) : 0;
  try { view.innerHTML = await views[tab](); }
  catch (e) { view.innerHTML = `<p class="err">${h(e.message)}</p>`; }
  if (tab !== render.tab) document.scrollingElement.scrollTop = 0;   // on a phone the page itself scrolls: another list starts at its top
  render.tab = tab;
  markSel();
  afterRender(view);
  const sc = view.querySelector('.list-scroll');
  if (sc) sc.scrollTop = keep;
  // a view may ask, once, to place the scroll itself after drawing (Schedule: jump to this week, keep the place when older weeks load)
  const after = render.after; render.after = null;
  if (sc && after) after(sc);
  view.classList.toggle('scrolled', (sc?.scrollTop ?? 0) > 2);
}
// go: where the Schedule starts after it ('now': today, what needs you first)
export const refilter = (go = 'now') => { renderCtl(); render.go = go; return render(); };

// Someone else wrote meanwhile (an agent, this app on another device), or a new day began: catch up, but never while
// something is open, dragged, selected or typed.
let looking = false;
async function look() {
  if (document.hidden || looking || !S.data) return;
  looking = true;
  try {
    const { version } = await api('/api/version');
    const calm = !document.querySelector('dialog[open], .menu') && !document.body.classList.contains('sorting') && getSelection().isCollapsed && document.activeElement?.id !== 'fq';
    if (calm && (version !== S.data.version || pane.behind)) { if (version !== S.data.version) await load(); pane.catchUp(); }
  } catch { /* offline for a moment: the next look finds it */ } finally { looking = false; }
}
setInterval(look, 5000);
for (const type of ['visibilitychange', 'focus', 'pageshow']) addEventListener(type, look);
