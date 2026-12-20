// Changes: the whole history, newest first, in day groups. One row per write per thing it changed (an item, a tag, a
// contact…): when, who (you, an agent, the system), what, and the changes in words. Scrolling down loads older writes
// until the beginning. Filters: who, what kind of thing, tags, words; or one thing only (its chip in the bar), reached
// from "All changes" in the details pane. Agent writes not reviewed yet carry a purple dot.
import { h, localDay, localTime } from '../util.js';
import { S, api, render, refilter } from '../core.js';
import { tagOk, wordsOk, setOk, noMatch } from '../filters.js';
import { listTable, dayLabel, topPill, listScroller } from '../ui.js';
import { subjectKey, subjectCell, subjectText, linesHtml, linesText, whoBadge, WHO, openable } from '../history.js';

const PAGE = 300;
const H = { rows: [], done: false, loading: false };   // the history loaded so far, newest first
const areaOf = key => (key.includes(':') ? key.slice(0, key.indexOf(':')) : 'item');

async function loadNewest() {
  const r = await api(`/api/changes?before=${S.data.max_seq + 1}&limit=${PAGE}`);
  H.rows = r.changes; H.done = !r.truncated;
}
// what was written since (a save in the pane, an agent): added on top
async function loadNewer() {
  const top = H.rows[0]?.seq ?? 0;
  if (S.data.max_seq <= top) return;
  const r = await api(`/api/changes?since=${top}&limit=1000`);
  H.rows.unshift(...r.changes.reverse());
}
async function loadOlder() {
  if (H.loading || H.done) return;
  H.loading = true;
  try {
    const r = await api(`/api/changes?before=${H.rows.at(-1)?.seq ?? 1}&limit=${PAGE}`);
    H.rows.push(...r.changes); H.done = !r.truncated;
    await render();   // keeps the scroll position: older rows appear below
  } finally { H.loading = false; }
}

export async function changes() {
  if (render.tab !== 'changes' || !H.rows.length) await loadNewest(); else await loadNewer();
  // one write, one thing: one row
  const writes = new Map();
  for (const c of H.rows) {
    const k = `${c.save}|${subjectKey(c)}`;
    if (!writes.has(k)) writes.set(k, { key: subjectKey(c), rk: k, at: c.at, actor: c.actor, changes: [] });
    writes.get(k).changes.push(c);
  }
  const pend = new Set(S.data.pending.map(p => p.seq)), f = S.f;
  const rows = [...writes.values()].filter(w => (f.subject == null || w.key === f.subject) && setOk(f.who, w.actor) && setOk(f.area, areaOf(w.key))
    && (!S.tags.size || (S.itemMap[w.key] && tagOk(S.itemMap[w.key])))
    && wordsOk(`${WHO[w.actor]} ${subjectText(w.key, w.changes)} ${linesText(w.changes)}`));
  const groups = [];
  for (const w of rows) {
    const day = localDay(w.at), pending = w.changes.some(c => pend.has(c.seq));
    if (groups.at(-1)?.key !== day) groups.push({ key: day, label: dayLabel(day), rows: [] });
    groups.at(-1).rows.push({
      cls: [S.itemMap[w.key]?.draft && 'draft', pending && 'pending'].filter(Boolean).join(' '),
      attrs: `${openable(w.key) ? ` data-id="${h(w.key)}"` : ''} data-key="${h(w.rk)}"`,
      cells: `<td class="c-when"><b class="sel-text">${localTime(w.at)}</b></td>
        <td class="c-who">${whoBadge(w.actor, pending)}</td>
        <td class="what">${subjectCell(w.key, w.changes)}</td>
        <td class="c-diff">${linesHtml(w.changes)}</td>`,
    });
  }
  render.after = fillUp;
  return listTable({
    cols: 'changes', cls: 'changes', groups, labelled: true, empty: noMatch('No changes yet.'),
    head: '<th>Time</th><th>Who</th><th data-grip>What</th><th class="c-diff">Changes</th>',
    foot: H.done ? '<div class="list-lead end">Beginning of history</div>' : '<div class="list-lead">Loading older changes…</div>',
  }) + topPill('Back to the newest');
}

// older writes load as you near the bottom, and right away while the rows shown don't fill the list
const onChanges = () => S.tab === 'changes' && !S.q && document.querySelector('#view table.changes');
function fillUp() { const sc = listScroller(); if (onChanges() && sc.scrollHeight - sc.scrollTop - sc.clientHeight < sc.clientHeight) loadOlder(); }
document.addEventListener('scroll', () => { if (onChanges()) fillUp(); }, { capture: true, passive: true });

// "All changes" in the details pane: this tab, about that one thing
document.addEventListener('click', e => {
  const b = e.target.closest('[data-history]'); if (!b) return;
  e.preventDefault();
  S.f.subject = b.dataset.history; S.q = '';
  S.tab = localStorage.tab = 'changes';
  refilter();
});
