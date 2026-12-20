// Wait dialog: on whom (pick a contact or type a new name), since when (today), when to follow up.
import { h, addDays } from './util.js';
import { S, api, load, toast } from './core.js';
import { closeMenus } from './ui.js';
import { dateField, setDate } from './datefield.js';
import { pane } from './pane.js';

export async function openWaitDialog(id) {
  closeMenus();
  const it = S.itemMap[id], t = S.data.today;
  if (!it) return;
  if (it.state !== 'open') return toast('Only an open item can wait on someone');
  document.querySelector('dialog.dlg')?.remove();
  const dlg = document.createElement('dialog'); dlg.className = 'dlg';
  const cur = it.wait_id ? it : null;
  dlg.innerHTML = `<form method="dialog">
    <h3>Waiting on someone</h3><p class="sub">#${it.id} ${h(it.title)}</p>
    <label>On whom</label><input name="who" list="wait-contacts" required autocomplete="off" placeholder="e.g. City tax office" value="${h(cur?.wait_contact ?? '')}">
    <datalist id="wait-contacts">${S.data.contacts.map(c => `<option value="${h(c.name)}">${c.kind}</option>`).join('')}</datalist>
    <div class="newwho" hidden><span class="sub">New contact:</span> <label><input type="radio" name="kind" value="org" checked> organisation</label> <label><input type="radio" name="kind" value="person"> person</label></div>
    <label>Since</label>${dateField('since', cur?.wait_since ?? t, `max="${t}"`)}
    <label>Follow up on</label><div class="fu">${dateField('follow_up_on', cur?.wait_follow_up_on ?? addDays(t, 7), 'required')}
      ${[3, 7, 14].map(n => `<button type="button" class="btn" data-fu="${n}">+${n} d</button>`).join('')}</div>
    <label>Waiting for <span class="sub">(optional)</span></label><input name="note" maxlength="200" placeholder="e.g. confirmation that the documents arrived" value="${h(cur?.wait_note ?? '')}">
    <div class="err"></div>
    <div class="toolbar"><button class="btn btn-primary" value="save">${cur ? 'Save' : 'Start waiting'}</button><button class="btn" value="cancel" formnovalidate>Cancel</button></div>
  </form>`;
  document.body.append(dlg);
  const fm = dlg.querySelector('form'), who = fm.who;
  const known = () => S.data.contacts.find(c => c.name.toLowerCase() === who.value.trim().toLowerCase());
  const sync = () => { dlg.querySelector('.newwho').hidden = !who.value.trim() || !!known(); };
  who.oninput = sync; sync();
  dlg.addEventListener('click', e => {
    const b = e.target.closest('[data-fu]'); if (b) setDate(fm.follow_up_on, addDays(fm.since.value || t, +b.dataset.fu));
    if (e.target === dlg) dlg.close();                    // click on the backdrop
  });
  fm.onsubmit = async e => {
    if (e.submitter?.value === 'cancel') return;
    e.preventDefault();
    const c = known();
    try {
      await api('/api/waits', { item_id: id, contact_id: c?.id, new_contact: c ? undefined : { name: who.value, kind: fm.kind.value },
        since: fm.since.value, follow_up_on: fm.follow_up_on.value, note: fm.note.value });
      dlg.close(); toast(`Waiting on ${who.value.trim()}`); await load(); if (pane.sel === String(id)) pane.refresh();
    } catch (err) { dlg.querySelector('.err').textContent = err.message; }
  };
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal(); who.focus();
}
