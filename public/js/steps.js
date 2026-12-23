// Undated steps of a chain. Until its turn comes, one is a slim row below the step it follows; once every step before it
// is done or dropped it comes up as a row of its own and asks for a date, or for who it waits on (openStepDialog).
import { h, addDays, isDesktop } from './util.js';
import { S, CLOSED, api, load, toast, short, undoLast, joinUndo } from './core.js';
import { KIND, kindIcon, segRadio } from './ui.js';
import { dateField, setDate } from './datefield.js';
import { openDialog, keepDialog, lostDialog } from './dialog.js';
import { waitFields, wireWait, openWaitDialog } from './wait.js';
import { chainSteps } from './chains.js';
import { pane } from './pane.js';

// which undated steps are listed below which row: a Map of the row's item id -> its steps, in order.
// A row is a dated step, or an undated one whose turn it is or was. (Steps left in front after their dated one was deleted go below the first row there is.)
export function stepsBelow() {
  const below = new Map();
  for (const { id } of S.data.chains) {
    let host = null, live = null; const early = [];
    for (const s of chainSteps(id)) {
      if (s.at_date || s.is_next || s.closed_day) {
        host = s.id; below.set(host, early.splice(0)); if (!CLOSED.includes(s.state)) live = s.id;
      }
      // what is still to come never stays behind with a step that is over, while one before it is open
      else if (host != null) below.get(CLOSED.includes(s.state) ? host : live ?? host).push(s); else if (!CLOSED.includes(s.state)) early.push(s);
    }
  }
  return below;
}

const waitingForDate = () => new Set(S.data.items.filter(i => i.needs_date).map(i => i.id));
// run a write, reload, and if it was now a next step's turn, ask about that one
export async function thenNext(write) {
  const before = waitingForDate();
  const r = await write();
  await load();
  const next = S.data.items.find(i => i.needs_date && !before.has(i.id));
  if (next) openStepDialog(next.id, r);
  return r;
}

// by: what the write answered that made it its turn (the item just closed, and its save, to take it back from here)
export function openStepDialog(id, by) {
  const save = by?.save;
  const it = S.itemMap[id]; if (!it?.needs_date) return;
  const steps = chainSteps(it.chain_id), prev = CLOSED.includes(by?.state) ? by : steps.slice(0, steps.findIndex(s => s.id === it.id)).filter(s => CLOSED.includes(s.state)).at(-1);
  const rest = steps.filter(s => s.state === 'open').length;
  const how = it.kind === 'result' ? 'wait' : 'date';
  const dlg = openDialog(`<form method="dialog" data-how="${how}">
    <h3>Next: ${h(it.title)}</h3><p class="sub">${prev ? `“<span class="prev">${h(prev.title)}</span>” is ${prev.state}. ` : ''}When is this one, or who are you waiting on?${save ? ' <button type="button" class="btn-link" data-undo-step>Undo</button>' : ''}</p>
    ${segRadio('how', how, [['date', 'Set a date'], ['wait', 'Wait on someone']])}
    <fieldset data-for="date">
      <label>Type</label>${segRadio('type', it.kind, Object.entries(KIND).map(([k, [label]]) => [k, label, kindIcon(k, true)]))}
      <label>Date</label><div class="fu">${dateField('at_date', '', 'required')}<input type="time" name="at_time" title="Time (optional)"><span class="fu-days">${[0, 1, 7].map(n => `<button type="button" class="btn" data-day="${n}">${n ? `+${n} d` : 'Today'}</button>`).join('')}</span></div>
    </fieldset>
    <fieldset data-for="wait">${waitFields()}</fieldset>
    <div class="err"></div>
    <div class="toolbar"><button class="btn btn-primary" value="save">Save</button><button class="btn" value="cancel" formnovalidate>Later</button><span class="grow"></span><button class="btn good" value="done" formnovalidate>Already done</button>${steps.some(s => s.state === 'dropped') || !steps.some(s => s.at_date) ? `<button class="btn bad" value="drop" formnovalidate title="Everything still open in this chain">Drop the rest${rest > 1 ? ` (${rest})` : ''}</button>` : ''}</div>
  </form>`);
  const fm = dlg.querySelector('form'), saveWait = wireWait(fm);
  const show = () => { fm.dataset.how = fm.how.value; for (const f of fm.querySelectorAll('fieldset')) f.disabled = f.dataset.for !== fm.how.value; };   // a disabled part is not checked or sent
  fm.addEventListener('change', e => { if (e.target.name === 'how') { show(); if (fm.how.value === 'wait') fm.who.focus(); } });
  fm.querySelector('[data-undo-step]')?.addEventListener('click', () => { dlg.close(); undoLast(); });
  fm.addEventListener('click', e => { const b = e.target.closest('[data-day]'); if (b) setDate(fm.at_date, addDays(S.data.today, +b.dataset.day)); });
  show();
  if (isDesktop()) (how === 'wait' ? fm.who : fm.querySelector('.date-text')).focus();   // not on Undo
  keepDialog(dlg, { step: id });
  fm.onsubmit = async e => {
    const what = e.submitter?.value;
    if (what === 'cancel') return;
    e.preventDefault();
    try {
      if (what === 'drop') { await api(`/api/chains/${it.chain_id}/drop`, {}); if (save) joinUndo(2); dlg.close(); await load(); toast('Dropped the rest'); return pane.catchUp(); }
      await thenNext(async () => {
        const r = what === 'done' ? await patch(id, { state: 'done' })
          : fm.how.value === 'wait' ? await saveWait(id)
          : await patch(id, { schedule: { kind: fm.type.value, at_date: fm.at_date.value, at_time: fm.at_time.value } });
        dlg.close(); return r;
      });
      toast(what === 'done' ? `${it.title}: done` : fm.how.value === 'wait' ? `Waiting on ${fm.who.value.trim()}` : `${it.title}: ${short(fm.at_date.value, true)}`);
      pane.catchUp();                                                  // also what is open beside it: its Chain section
    } catch (err) { dlg.querySelector('.err').textContent = err.message; }
  };
}
// a dialog that was open when the app was closed or reloaded is back, with what was typed
export function restoreDialog() {
  const lost = lostDialog(); if (!lost) return;
  if (lost.step) openStepDialog(lost.step); else if (S.itemMap[lost.wait]) openWaitDialog(lost.wait, true);
  const fm = document.querySelector('dialog[open] form'); if (!fm) return;
  for (const [k, v] of Object.entries(lost.vals)) {
    const f = fm.elements[k]; if (!f) continue;
    if (f.type === 'date') setDate(f, v); else f.value = v;                // (radio buttons are set as a group)
  }
  for (const f of fm.querySelectorAll('input:checked, [name=who]')) f.dispatchEvent(new Event(f.name === 'who' ? 'input' : 'change', { bubbles: true }));
}
const patch = (id, body) => api(`/api/items/${id}`, body, 'PATCH');
document.addEventListener('click', e => { const b = e.target.closest('[data-step]:is(button)'); if (b) openStepDialog(b.dataset.step); });
