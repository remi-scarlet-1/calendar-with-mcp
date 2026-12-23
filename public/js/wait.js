// Who an open item waits on: whom (pick a contact or type a new name), since when (today), when to follow up.
// The fields are shared by the wait dialog here and the next-step dialog (steps.js).
import { h, addDays, plain, german } from './util.js';
import { S, api, load, toast, short } from './core.js';
import { openDialog, keepDialog } from './dialog.js';
import { dateField, setDate } from './datefield.js';
import { pane } from './pane.js';

// cur: the item as it waits now, or nothing
export const waitFields = cur => `<div class="f wide"><label>On whom</label><input name="who" list="wait-contacts" required autocomplete="off" placeholder="e.g. City tax office" value="${h(cur?.wait_contact ?? '')}">
    <datalist id="wait-contacts">${S.data.contacts.map(c => `<option value="${h(c.name)}">${c.kind === 'org' ? 'Organisation' : 'Person'}</option>`).join('')}</datalist>
    <div class="newwho" hidden><span class="sub">New contact:</span> <label><input type="radio" name="kind" value="org" checked> organisation</label> <label><input type="radio" name="kind" value="person"> person</label><div class="alike"></div></div></div>
    <div class="f"><label>Since</label>${dateField('since', cur?.wait_since ?? S.data.today, `max="${S.data.today}"`)}</div>
    <div class="f"><label>Follow up on</label><div class="fu">${dateField('follow_up_on', cur?.wait_follow_up_on ?? addDays(S.data.today, 7), 'required')}
      <span class="fu-days">${[3, 7, 14].map(n => `<button type="button" class="btn" data-fu="${n}">+${n} d</button>`).join('')}</span></div><span class="sub fu-late" hidden></span></div>
    <div class="f wide"><label>Waiting for <span class="sub">(optional)</span></label><input name="note" maxlength="200" placeholder="e.g. confirmation that the documents arrived" value="${h(cur?.wait_note ?? '')}"></div>`;

// wires those fields in a form; returns save(item id)
// it: the item, to warn when the follow-up comes after its own day
export function wireWait(fm, it) {
  const late = () => { const x = fm.querySelector('.fu-late'), last = !it?.unit && it?.kind !== 'result' && (it?.end_date ?? it?.at_date); x.hidden = !(last && last >= S.data.today && fm.follow_up_on.value > last); if (!x.hidden) x.textContent = `That is after its own day, ${short(last, true)}.`; };
  fm.addEventListener('input', late); late();
  const who = fm.who, known = () => S.data.contacts.find(c => c.name.toLowerCase() === who.value.trim().toLowerCase());
  // known by a part of the name, whatever the accents: offered before a second contact is made for the same person
  const alike = () => { const q = plain(who.value.trim()), g = german(who.value.trim()); return q.length < 2 || known() ? [] : S.data.contacts.filter(c => plain(c.name).includes(q) || german(c.name).includes(g)).slice(0, 4); };
  let picked = false, asked = '', waited = it?.wait_id; fm.querySelector('.newwho').addEventListener('change', () => { picked = true; });
  const sync = () => {
    fm.querySelector('.newwho').hidden = !who.value.trim() || !!known();
    const like = alike(); fm.querySelector('.alike').innerHTML = like.length ? `<span class="sub">or</span> ${like.map(c => `<button type="button" class="chip" data-who="${h(c.name)}">${h(c.name)}</button>`).join('')}` : '';
    if (!picked) fm.kind.value = /^(prof|dr|herr|frau|mr|mrs|ms)\b/i.test(who.value.trim()) ? 'person' : 'org';
  };
  who.addEventListener('input', sync); sync();
  fm.addEventListener('click', e => { const w = e.target.closest('[data-who]'); if (w) { who.value = w.dataset.who; sync(); who.dispatchEvent(new Event('input', { bubbles: true })); return; }
    const b = e.target.closest('[data-fu]'); if (b) setDate(fm.follow_up_on, addDays(S.data.today, +b.dataset.fu)); });
  return id => {
    const c = known(), like = alike();
    if (!c && like.length && asked !== who.value) { asked = who.value; throw new Error(`Is it ${like.map(x => x.name).join(' or ')}? Pick it above, or save again for a new contact “${who.value.trim()}”.`); }
    return api('/api/waits', { item_id: id, wait_id: it?.wait_id && it.state === 'open' ? waited : undefined, contact_id: c?.id, new_contact: c ? undefined : { name: who.value, kind: fm.kind.value },
      since: fm.since.value, follow_up_on: fm.follow_up_on.value, note: fm.note.value });
  };
}

// now: keep it over a reload even before anything is typed
export function openWaitDialog(id, now) {
  const it = S.itemMap[id];
  if (!it) return;
  const cur = it.wait_id ? it : null;
  const dlg = openDialog(`<form method="dialog">
    <h3>Waiting on someone</h3><p class="sub">#${it.id} ${h(it.title)}</p>
    ${waitFields(cur)}
    <div class="err"></div>
    <div class="toolbar"><button class="btn btn-primary" value="save">${cur ? 'Save' : 'Start waiting'}</button><button class="btn" value="cancel" formnovalidate>Cancel</button></div>
  </form>`);
  const fm = dlg.querySelector('form'), save = wireWait(fm, it);
  fm.onsubmit = async e => {
    if (e.submitter?.value === 'cancel') return;
    e.preventDefault();
    try {
      if (it.state !== 'open') await api(`/api/items/${id}`, { state: 'open' }, 'PATCH');   // waiting again: it is open again
      await save(id);
      const name = fm.who.value.trim();
      dlg.close(); toast(`Waiting on ${name}`); await load(); if (pane.sel === String(id)) pane.refresh();
    } catch (err) {
      if (err.stale) { dlg.close(); await load(); pane.refresh(); return toast(err.message, { undo: false }); }
      dlg.querySelector('.err').textContent = err.message;
    }
  };
  keepDialog(dlg, { wait: id }, now);
  fm.who.focus();
}
