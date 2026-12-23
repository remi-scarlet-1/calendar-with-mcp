// Calendar web UI. Plain JS modules, no build step. Talks to /api (actor = web).
//   core.js     state (S), server calls, load + render      ui.js       shared pieces: chips, pills, rows, menus
//   filters.js  control bar + list filters                 columns.js  list table layout and resizing
//   views/      one module per tab                         pane.js     details pane; editor.js, wait.js, refs.js inside it
//   status.js   state menu of a status pill                select-text.js  text selection inside one piece
//   history.js  the change log in words (Review, Changes, the pane)
import { $, h, isDesktop } from './util.js';
import { S, load, refilter, fail } from './core.js';
import { ripple } from './ui.js';
import { pane, initPane } from './pane.js';
import { openStatusMenu } from './status.js';
import { recenter } from './views/agenda.js';
import './select-text.js';
import './mobile.js';
import './steps.js';
import { openFromAlert } from './alerts.js';

$('#tabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (!isDesktop() && pane.open && !pane.collapse()) return;   // a phone on its side: the tabs stay in view beside the pane
  if (b.dataset.tab === 'agenda' && S.tab === 'agenda' && !S.q) return recenter();   // Schedule again: back to this week
  S.tab = localStorage.tab = b.dataset.tab; S.q = ''; refilter();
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
    pane.select(row.dataset.id, date, row.dataset.key ?? null);
  } catch (err) { fail(err); }
});

// J / K: the next / previous row into the details pane (Review, Changes, Tags & contacts)
document.addEventListener('keydown', e => {
  if ((e.key !== 'j' && e.key !== 'k') || !['review', 'changes', 'manage'].includes(S.tab) || S.q) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open], .menu')) return;
  const rows = [...document.querySelectorAll('#view tr.row[data-id]')], cur = rows.findIndex(r => r.classList.contains('selected'));
  const next = rows[cur < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, cur + (e.key === 'j' ? 1 : -1)))];
  if (!next) return;
  e.preventDefault();
  if (pane.select(next.dataset.id, null, next.dataset.key ?? null)) next.scrollIntoView({ block: 'nearest' });
});

initPane();
load().then(openFromAlert).catch(e => { $('#view').innerHTML = `<p class="err">${h(e.message)}</p>`; });
