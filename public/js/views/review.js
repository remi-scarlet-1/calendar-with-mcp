// Review: what agents changed that you have not accepted yet. One row per thing they changed (an item, a tag, a
// contact…) with what its pending changes amount to in words, in day groups by its latest change, oldest first: a queue to clear.
// Accept marks the writes as seen (drafts in them become yours); Revert undoes them; the arrow on a line undoes just
// that line. Clicking a row opens it in the details pane, which shows the same purple box. Keys: J / K move, A accepts,
// R reverts the selected row. Accept all / Revert all act on the rows listed.
import { $, h, I, localDay, localTime } from '../util.js';
import { chainSteps } from '../chains.js';
import { S, api, load, toast, fail, render, short } from '../core.js';
import { tagOk, wordsOk, noMatch } from '../filters.js';
import { listTable, dayLabel, topPill, goesOnFrom, goesOnAs, endedFor } from '../ui.js';
import { bySubject, changeLines, lineHtml, linesText, subjectCell, subjectIcon, subjectText, subjectName, openable } from '../history.js';
import { pane } from '../pane.js';
import { ask } from '../dialog.js';

let all = [], shown = [];   // every pending row, and the ones the filters let through (in order)

export async function review() {
  const { changes } = await api('/api/reviews');
  all = bySubject(changes).map(g => ({
    ...g, saves: [...new Set(g.changes.flatMap(c => c.saves))], seqs: g.changes.flatMap(c => c.seqs),
    at: g.changes.reduce((m, c) => (c.at > m ? c.at : m), ''),
  })).sort((a, b) => a.at.localeCompare(b.at));
  shown = all.filter(r => (!S.tags.size || (S.itemMap[r.key] && tagOk(S.itemMap[r.key]))) && wordsOk(`${subjectText(r.key, r.changes)} ${linesText(r.changes)}`));
  // the steps of one chain stand together, in the chain's order, where the first of them would
  const chainOf = r => S.itemMap[r.key]?.chain_id, byDay = shown.map(r => `${localDay(r.at)}|${chainOf(r)}`), first = shown.map((r, k) => (chainOf(r) == null ? k : byDay.indexOf(byDay[k])));
  shown = shown.map((r, k) => [first[k], chainOf(r) == null ? 0 : chainSteps(chainOf(r)).findIndex(s => String(s.id) === r.key), r]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
  const groups = [];
  for (const r of shown) {
    const day = localDay(r.at);
    if (groups.at(-1)?.key !== day) groups.push({ key: day, label: dayLabel(day), rows: [] });
    groups.at(-1).rows.push(row(r));
  }
  render.after = syncBar;
  return listTable({
    cols: 'review', cls: 'review', groups, labelled: true,
    empty: noMatch('Nothing to review. When an agent changes something, it waits here until you accept or revert it.'),
    head: '<th colspan="2">When</th><th data-grip>What</th><th class="c-diff">Changes</th><th class="c-act"></th>',
  }) + topPill('Back to the oldest');
}

function row(r) {
  const it = S.itemMap[r.key], lines = changeLines(r.changes), n = new Set(r.changes.flatMap(c => c.writes ?? [])).size;
  // with more than one line, each can be undone on its own
  const undo = l => (lines.length > 1 && !l.whole && l.seqs.length ? `<button class="cl-undo" data-undo="${l.seqs.join(',')}" data-only="${l.cols?.join(',') ?? ''}" title="Revert just this">${I.undo}</button>` : '');
  const same = x => x.title.trim().toLowerCase(), twins = it?.draft ? S.data.items.filter(x => x.id !== it.id && x.state === 'open' && (x.chain_id == null || x.chain_id !== it.chain_id)) : [],
    before = goesOnFrom(it), after = goesOnAs(it), twin = !before && twins.find(x => same(x) === same(it)), near = !before && !twin && twins.find(x => same(x).length > 7 && same(it).length > 7 && (` ${same(x)} `.includes(` ${same(it)} `) || ` ${same(it)} `.includes(` ${same(x)} `)));   // entered twice?
  return {
    cls: it?.draft ? 'draft' : '',
    attrs: `${openable(r.key) ? ` data-id="${h(r.key)}"` : ''} data-rkey="${h(r.key)}"`,
    cells: `<td class="c-kind">${subjectIcon(r.key)}</td>
      <td class="c-when"><b class="sel-text">${localTime(r.at)}</b>${n > 1 ? `<div class="sub">${n} writes</div>` : ''}</td>
      <td class="what">${subjectCell(r.key, r.changes)}${before ? `<div class="sub">Goes on from #${before.id}, which ends ${short(before.until_date)}</div>` : after ? `<div class="sub">Goes on as #${after.id} from ${short(after.day ?? after.at_date)}</div>` : ''}${twin || near ? `<div class="sub twin">${twin ? 'Same title as' : 'Like'} #${(twin || near).id}${near ? ` ${h(near.title)}` : ''}${(twin || near).day ? `, ${short((twin || near).day)}` : ''}</div>` : ''}</td>
      <td class="c-diff">${lines.filter(l => !(it?.draft && l.v === 'Created as a draft')).map(l => lineHtml(l, undo(l))).join('')}</td>
      <td class="c-act"><span class="acts"><button class="btn btn-sm good" data-accept>Accept</button><button class="btn btn-sm bad" data-revert>${it?.draft ? 'Reject' : 'Revert'}</button></span></td>`,
  };
}

// the bar's Accept all / Revert all act on the rows listed
function syncBar() {
  const a = document.querySelector('#ctl [data-acceptall]'), r = document.querySelector('#ctl [data-revertall]');
  if (!a) return;
  a.disabled = r.disabled = !shown.length;
  a.querySelector('.count').textContent = shown.length > 1 ? shown.length : '';
}

async function accept(rs) {
  // typed in the details and not saved yet: it belongs to what is accepted
  if ($('#ed')?.dataset.dirty && rs.some(r => r.key === pane.sel)) {
    if (rs.length > 1) throw new Error(`${subjectName(pane.sel)} has changes you have not saved yet: save or discard them first.`);
    return $('#pane-body [data-dacc], #pane-body [data-pacc]')?.click();
  }
  if (rs.length > 1 && !await ask({ title: `Accept all ${rs.length}?`, html: '<p class="sub">Accepting cannot be undone.</p>', yes: 'Accept all', good: true })) return;   // it cannot be taken back
  const saves = [...new Set(rs.flatMap(r => r.saves))];
  await api('/api/reviews/ok', { save_id: saves });
  // a write that also changed something else is accepted whole: say so
  const also = all.filter(x => !rs.includes(x) && x.saves.some(s => saves.includes(s)));
  await settle(rs, rs.length > 1 ? `Accepted ${rs.length}` : also.length ? `Accepted (with ${also.map(x => subjectName(x.key, x.changes)).join(', ')}: saved in the same write)` : 'Accepted');
}
async function revert(rs, seqs = rs.flatMap(r => r.seqs), only, what) {
  const drafts = only ? [] : rs.filter(r => S.itemMap[r.key]?.draft && r.changes.some(c => c.table === 'items' && c.op === 'insert'));
  const made = rs.filter(r => r.changes.some(c => c.table === 'contacts' && c.op === 'insert')).length, count = (n, what) => (n ? [`${n} ${what}${n > 1 ? 's' : ''}`] : []), gone = [...count(drafts.length, 'draft'), ...count(made, 'new contact')];
  if (rs.length > 1 && !await ask({ title: `Undo ${seqs.length} agent change${seqs.length > 1 ? 's' : ''} on ${rs.length} things?`, html: gone.length ? `<p class="sub">Deleted with it: ${h(gone.join(', '))}.</p>` : '', yes: 'Revert all' })) return;
  // the undated drafts that follow a dated one hang on it: they go with it
  const tied = []; let end = { html: '', seqs: [] };
  if (rs.length === 1 && drafts.length && seqs.length === rs[0].seqs.length) {
    const me = S.itemMap[rs[0].key], steps = me.chain_id == null ? [] : chainSteps(me.chain_id), at = steps.findIndex(s => s.id === me.id);
    if (me.at_date && at === 0) for (const s of steps.slice(1)) { if (s.at_date) break; tied.push(s); }
    if (tied.some(s => !s.draft)) tied.length = 0;                    // one is accepted already: the server says what to do
    end = await endedFor(me);
    if (!await ask({ title: 'Reject and delete this draft?', html: `<p class="sub">${h(me.title)}</p>${tied.length ? `<p>What follows it goes too: ${h(tied.map(s => s.title).join(', '))}.</p>` : ''}${end.html}`, yes: 'Reject' })) return;
  }
  // a draft undone whole is rejected as a draft: deleted with everything on it (one by one, its later changes, such as
  // a move in your to-do order, would stand in the way)
  const whole = drafts.filter(r => r.seqs.every(q => seqs.includes(q)));
  const { kept } = await api('/api/reviews/revert', { only, drafts: [...tied.map(s => s.id).reverse(), ...whole.map(r => Number(r.key))], seqs: [...seqs.filter(q => !whole.some(r => r.seqs.includes(q))), ...end.seqs] });
  await settle(rs, whole.length && rs.length === 1 ? 'Draft rejected' : [what ? `Taken back: ${what}.` : 'Reverted.', ...kept].join(' '));   // kept: what is still in use, and by what
}
// after acting: the list redraws; a selected row that left hands the selection to the row now in its place (the next
// one in the queue), so you can keep going with A / R
let settled = 0;
async function settle(rs, msg) {
  const sel = pane.sel, at = shown.findIndex(r => r.key === sel), hit = rs.some(r => r.key === sel);
  toast(msg);
  await load(); settled = Date.now();
  if (!hit) return;
  const next = shown.find(r => r.key === sel) ?? shown[Math.min(at, shown.length - 1)];
  if (next?.key === sel) pane.refresh();
  else if (next && openable(next.key)) pane.set({ sel: next.key, date: null }, { force: true });
  else if (!openable(sel)) pane.deselect({ force: true });
  else pane.refresh();
}

const onReview = () => S.tab === 'review' && !S.q;
const rowOf = el => shown.find(r => r.key === el.closest('tr.row')?.dataset.rkey);
document.addEventListener('click', async e => {
  if (!onReview()) return;
  const b = e.target.closest('[data-accept], [data-revert], [data-undo], [data-acceptall], [data-revertall]'); if (!b) return;
  e.stopPropagation();
  if (Date.now() - settled < 400) return;                              // a second tap meant for the row that has just gone
  try {
    if (b.dataset.acceptall !== undefined) return await accept(shown);
    if (b.dataset.revertall !== undefined) return await revert(shown);
    const r = rowOf(b); if (!r) return;
    if (b.dataset.accept !== undefined) return await accept([r]);
    if (b.dataset.revert !== undefined) return await revert([r]);
    if (e.detail > 1) return;                                          // a double click: the next line is under the pointer by now
    await revert([r], b.dataset.undo.split(',').map(Number), b.dataset.only ? b.dataset.only.split(',') : undefined, b.closest('.cl').querySelector('.cl-k')?.textContent);
  } catch (err) { fail(err); }
}, true);
document.addEventListener('keydown', async e => {
  if (!onReview() || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open], .menu')) return;
  const k = e.key.toLowerCase(); if (k !== 'a' && k !== 'r') return;
  const r = shown.find(x => x.key === pane.sel); if (!r) return;
  e.preventDefault();
  try { await (k === 'a' ? accept([r]) : revert([r])); } catch (err) { fail(err); }
});
