// Details pane: an item, a tag, contact or glossary term (sel 'tag:Tax', 'contact:3', 'term:DMV'; see refs.js), or
// an agent token ('token:3'; see tokens.js).
// One state object, one transition function. Invariants (enforced in pane.set, nowhere else):
//   selecting something opens the pane; collapsing the pane deselects; where it covers the list, deselecting closes it.
// The only way to deselect without collapsing is deselect() (click on empty space, Escape on desktop).
// Desktop: docked, collapsible, open/closed remembered. Phone and tablet: full-screen overlay.
import { $, h, isDesktop } from './util.js';
import { closeMenus, newButton } from './ui.js';
import { short } from './core.js';
import { renderItem } from './editor.js';
import { renderRef } from './refs.js';
import { renderToken } from './tokens.js';

const NEW = '\u0000new';                                 // sel value for the new-item form
const isDirty = () => !!$('#ed')?.dataset.dirty || !!$('#steptitle')?.value.trim();
const isRef = sel => /^(tag|contact|term):/.test(sel) || (sel.startsWith(NEW) && sel !== NEW);
const isToken = sel => sel.startsWith('token:') || sel === NEW + 'token';
export const pane = {
  open: false,
  sel: null,                                              // item id, a reference ('tag:Tax'), NEW (+ 'tag' etc. for a new one), or null
  on: null,                                               // for one date of a series: its date in the series (it may have been moved)
  date: null,                                             // the date of the row it was picked from (a series shows several)
  key: null,                                              // the row it was picked from, where one thing has several rows (Changes)
  behind: false,                                          // something changed while someone typed here: still to catch up
  title: { text: '' },                                    // { id, text } of the shown item, set by the editor
  // force: skip the unsaved-changes check; soft: refuse silently instead of asking; rerender: redraw even if sel is unchanged
  set(change, { force = false, soft = false, rerender = false } = {}) {
    const next = { open: this.open, sel: this.sel, ...change };
    if (change.sel != null) next.open = true;
    if (!next.open) next.sel = null;
    if (next.sel === null && !isDesktop()) next.open = false;   // an overlay with nothing in it only hides the list
    if (change.sel !== undefined && change.date === undefined) next.date = null;
    if (change.sel !== undefined && change.on === undefined) next.on = null;
    if (change.sel !== undefined && change.key === undefined) next.key = null;
    const selChanged = next.sel !== this.sel;
    const dateChanged = next.date !== this.date, onChanged = next.on !== undefined && next.on !== this.on;
    if ((selChanged || onChanged) && !force && isDirty() && (soft || !confirm('Discard unsaved changes?'))) return false;
    if (selChanged && next.sel === null) $('#toast').style.bottom = '';   // no save bar to stay clear of any more
    if (selChanged && next.sel !== null && !isDesktop()) $('#toast').hidden = true;   // it is about something else, and in the way there
    if (selChanged && this.sel !== null) localStorage.removeItem('draft');   // saved or discarded
    Object.assign(this, next);
    if (isDesktop()) localStorage.pane = this.open ? '1' : '0';
    document.body.classList.toggle('pane-open', this.open);
    document.body.classList.toggle('pane-collapsed', !this.open);
    syncHeaderHeight();
    const tg = $('#pane-toggle'); tg.textContent = this.open ? '⟩' : '⟨'; tg.title = this.open ? 'Collapse details' : 'Expand details';
    markSel();
    if (selChanged || onChanged || rerender) this.draw(); else if (dateChanged) this.drawTitle();
    return true;
  },
  draw() {
    if (this.sel === null) emptyPane();
    else if (isToken(this.sel)) renderToken(this.sel.startsWith(NEW) ? { kind: 'token' } : this.sel);
    else if (isRef(this.sel)) renderRef(this.sel.startsWith(NEW) ? { kind: this.sel.slice(NEW.length) } : this.sel);
    else renderItem(this.sel === NEW ? null : this.sel);
  },
  select(id, date = null, key = null, on = null) { return this.set({ sel: String(id), date, key, on }); },
  // "#1 Dentist · 16 Dec": the date of the row you came from, else the item's own date
  drawTitle(fallbackDate) {
    if (fallbackDate !== undefined) this.fallbackDate = fallbackDate;
    const d = this.date || this.fallbackDate;
    // id and date are supporting details in grey; the title stands out
    $('#pane-title').innerHTML = (this.title.id != null ? `<span class="aux">#${this.title.id}</span> ` : '') + `<span class="t">${h(this.title.text)}</span>` + (d ? ` <span class="aux">· ${short(d)}</span>` : '');
  },
  create(kind = '') {
    if (this.open && this.sel === NEW + kind) { $('#ed :is(textarea, input):not([type=hidden], [type=radio])')?.focus(); return true; }   // it is open already
    if (!isDesktop()) $('#toast').hidden = true; return this.set({ sel: NEW + kind });
  },   // kind: '' an item, else 'tag', 'contact' or 'term'
  deselect(opts) { return this.set({ sel: null }, opts); },
  collapse() { return this.set({ open: false }); },
  expand() { return this.set({ open: true }); },
  refresh() { if (this.sel !== null) this.draw(); },      // after a change to the shown item
  // something else may have changed what is shown (an agent): draw it again, unless someone is typing in it
  // (an item keeps what is typed, and on a desktop the cursor; a phone would fold its keyboard away)
  catchUp() {
    if (this.sel === null || this.sel.startsWith(NEW)) { this.behind = false; return; }
    const other = isRef(this.sel) || isToken(this.sel), typing = $('#drawer').contains(document.activeElement) && document.activeElement.matches('input, textarea, select');
    this.behind = other ? isDirty() || typing : typing && !isDesktop();
    if (!this.behind) this.draw();
  },
  isNew(id, kind = '') { return id === NEW + kind; },
};

export function markSel() {
  document.querySelectorAll('#view .selected').forEach(el => el.classList.remove('selected'));
  document.querySelectorAll('#view .sibling').forEach(el => el.classList.remove('sibling'));
  if (!pane.sel || pane.sel === NEW) { document.querySelectorAll('#view .rippling').forEach(el => el.classList.remove('rippling')); return; }
  const rows = [...document.querySelectorAll(`#view [data-id="${CSS.escape(pane.sel)}"]`)];
  // one row is the selection; other dates of the same series (other writes of the same item) only get a hint
  const own = pane.on && rows.some(r => r.dataset.on) ? rows.find(r => r.dataset.on === pane.on)   // that date of a series may not be listed
    : rows.find(r => pane.key && r.dataset.key === pane.key) ?? rows.find(r => pane.date && r.dataset.date === pane.date) ?? rows[0];
  rows.forEach(r => r.classList.add(r === own ? 'selected' : 'sibling'));
  document.querySelectorAll('#view .rippling:not(.selected)').forEach(el => el.classList.remove('rippling'));   // a ripple never outlives its selection
}

function emptyPane() {
  $('#pane-title').textContent = '';
  $('#pane-body').innerHTML = `
    <div class="empty-pane">
      <svg viewBox="-8 0 120 100" width="132" height="110" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M22 58 L50 70 L78 58 L78 88 L50 98 L22 88 Z"/><path d="M50 70 L50 98"/>
        <path d="M22 58 L10 46 L38 36 L50 50" opacity=".8"/><path d="M78 58 L90 46 L62 36 L50 50" opacity=".8"/>
        <path class="fly-trail" d="M46 41 C 44 32, 50 27, 58 27.5 C 68 28, 73 18, 67 13 C 61 8.5, 54 16, 60.5 22.5 C 65 27.5, 72 30.5, 78.5 27.5 C 85 24.5, 86 17.5, 92 16" stroke-dasharray="2 5" opacity=".55"/>
        <g class="fly"><g class="fly-bob"><ellipse cx="100" cy="14" rx="4.5" ry="3" fill="currentColor" stroke="none"/>
        <path class="wing wl" d="M98 11 C 93 3, 88 6, 96 11" stroke-width="1.5"/><path class="wing wr" d="M101 11 C 104 2, 110 4, 102 11" stroke-width="1.5"/></g></g>
      </svg>
      <h3>No details</h3>
      <p class="sub">Select an item to see and edit it here, or start a new one.</p>
      ${newButton()}
    </div>`;
}

// click on empty space: deselect, keep the pane open, never discard unsaved edits
document.addEventListener('click', e => {
  if (!isDesktop() || pane.sel === null) return;
  if (e.target.closest('#drawer, .pane-grip, [data-id], button, input, select, textarea, label, a, .chip, .menu, dialog, #toast')) return;
  pane.deselect({ soft: true });
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
  if (document.querySelector('.menu')) return closeMenus();
  if (isDesktop()) pane.deselect(); else pane.collapse();
});
// (an item's form keeps count itself, field by field: editor.js)
$('#drawer').addEventListener('input', e => { if (e.target.closest('#ed') && (isRef(pane.sel) || isToken(pane.sel))) $('#ed').dataset.dirty = '1'; });
$('#pane-toggle').addEventListener('click', () => (pane.open ? pane.collapse() : pane.expand()));

// drag the pane edge to resize (remembered); double-click: default width
const grip = $('.pane-grip');
const setPaneW = w => { if (w) { localStorage.paneW = w; document.documentElement.style.setProperty('--pane-w', `max(320px, min(${w}, 100vw - 760px))`); }   // the list keeps room for its titles
   else { delete localStorage.paneW; document.documentElement.style.removeProperty('--pane-w'); } };
if (localStorage.paneW) setPaneW(localStorage.paneW);
grip.addEventListener('mousedown', e => {
  e.preventDefault(); document.body.classList.add('resizing', 'resizing-pane');
  const move = ev => setPaneW(Math.max(320, Math.min(innerWidth - ev.clientX, innerWidth - 760)) + 'px');
  const up = () => { document.body.classList.remove('resizing', 'resizing-pane'); removeEventListener('mousemove', move); removeEventListener('mouseup', up); };
  addEventListener('mousemove', move); addEventListener('mouseup', up);
});
grip.addEventListener('dblclick', () => setPaneW(null));

// the pane's title row is exactly as tall as the top bar (which can wrap onto two rows)
function syncHeaderHeight() { document.documentElement.style.setProperty('--hdr-h', $('header').offsetHeight + 'px'); }
new ResizeObserver(syncHeaderHeight).observe($('header'));

export function initPane() {
  emptyPane();
  pane.set({ open: isDesktop() && localStorage.pane !== '0' });
}
