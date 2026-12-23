// Calendar web UI. Plain JS modules, no build step. Talks to /api (actor = web).
//   core.js     state (S), server calls, load + render      ui.js       shared pieces: chips, pills, rows, menus
//   filters.js  control bar + list filters                 columns.js  list table layout and resizing
//   views/      one module per tab                         pane.js     details pane; editor.js, wait.js, refs.js inside it
//   status.js   state menu of a status pill                select-text.js  text selection inside one piece
//   history.js  the change log in words (Review, Changes, the pane)
import { $, h, isDesktop } from './util.js';
import { S, load, refilter, fail, toast, undoLast } from './core.js';
import { ripple, listScroller, offsetIn, closeMenus } from './ui.js';
import { pane, initPane } from './pane.js';
import { openStatusMenu } from './status.js';
import { recenter } from './views/agenda.js';
import './select-text.js';
import './mobile.js';
import { restoreDialog } from './steps.js';
import { openFromAlert } from './alerts.js';
import { restoreDraft } from './editor.js';

$('#tabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (!isDesktop() && pane.open && !pane.collapse()) return;   // a phone on its side: the tabs stay in view beside the pane
  if (b.dataset.tab === 'agenda' && S.tab === 'agenda' && !S.q) return recenter();   // Schedule again: back to this week
  S.tab = localStorage.tab = b.dataset.tab; S.q = ''; S.f.q = '';
  refilter(); load().then(() => pane.catchUp()).catch(fail);           // at once from what is known, then with what others wrote meanwhile
});

// every click in the list area: buttons by their data attribute, otherwise the row it landed on
$('#view').addEventListener('click', async e => {
  const t = e.target, d = t.closest('button')?.dataset ?? {};
  try {
    const pill = t.closest('.stpill');
    if (pill) { e.stopPropagation(); return openStatusMenu(pill); }
    if (t.closest('button, input, a, .chip.more')) return;
    const row = t.closest('[data-id]');
    if (!row?.dataset.id || !getSelection().isCollapsed) return;       // finishing a text selection is not a click
    const date = row.dataset.date ?? null;
    if (row.classList.contains('row') && !row.classList.contains('selected')) ripple(row, e);
    pane.select(row.dataset.id, date, row.dataset.key ?? null, row.dataset.on ?? null);
  } catch (err) { fail(err); }
});

// J / K or the arrow keys: the next / previous row into the details pane (down from the filter field: the first one);
// Enter goes on into the pane; S opens the row's status menu, D sets it to done. Ctrl (⌘) + S or Enter saves what the pane shows, Ctrl + Z takes the last action back.
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'Enter') && !document.querySelector('dialog[open]')) {
    const ed = $('#ed'), save = $('#save'); if (!ed || !pane.open) return;
    e.preventDefault(); if (!save.disabled) ed.requestSubmit(save); return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z') {   // in a text field it is the field's own
    if (e.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open], .menu')) return;
    e.preventDefault(); undoLast(); return;
  }
  if (e.target.id === 'fq' && e.key === 'ArrowDown') { e.preventDefault(); e.target.blur(); const first = document.querySelector('#view tr.row[data-id]'); if (first && pane.select(first.dataset.id, first.dataset.date ?? null, first.dataset.key ?? null, first.dataset.on ?? null)) first.scrollIntoView({ block: 'nearest' }); return; }
  if (e.key === 'Enter' && e.target === document.body && pane.sel != null && !document.querySelector('dialog[open], .menu')) { const f = $('#ed')?.querySelector('input:not([type=hidden]), textarea'); if (f) { e.preventDefault(); f.focus(); } return; }
  // S: the selected row's status menu; D: done
  if (['s', 'd'].includes(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest?.('input, textarea, select, [contenteditable]') && !document.querySelector('dialog[open], .menu')) {
    const pill = document.querySelector('#view tr.row.selected .stpill'); if (!pill) return;
    if (e.key === 'd' && $('#ed')?.dataset.dirty) { e.preventDefault(); return toast('Save or discard what you typed first', { undo: false }); }
    e.preventDefault(); openStatusMenu(pill); document.querySelector(e.key === 'd' ? '.menu [data-set=done]:not(.cur)' : '.menu button')?.[e.key === 'd' ? 'click' : 'focus'](); if (e.key === 'd') closeMenus(); return;
  }
  const step = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 }[e.key]; if (!step) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open], .menu')) return;
  const rows = [...document.querySelectorAll('#view tr.row[data-id]')], cur = rows.findIndex(r => r.classList.contains('selected'));
  const next = rows[cur < 0 ? firstInView(rows) : Math.max(0, Math.min(rows.length - 1, cur + step))];
  if (!next) return;
  e.preventDefault();
  if (pane.select(next.dataset.id, next.dataset.date ?? null, next.dataset.key ?? null, next.dataset.on ?? null)) next.scrollIntoView({ block: 'nearest' });
});
const firstInView = rows => { const sc = listScroller(); return Math.max(0, rows.findIndex(r => offsetIn(r, sc) >= 0)); };

initPane();
load().then(restoreDraft).then(restoreDialog).then(openFromAlert).catch(e => { $('#view').innerHTML = `<p class="err">${h(e.message)}</p>`; });
