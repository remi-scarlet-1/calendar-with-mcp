// Dialogs: one open at a time. A press on the backdrop or Escape closes it.
import { el } from './util.js';
import { closeMenus, oneTap } from './ui.js';

// html goes into the dialog as it is; returns the dialog (it removes itself once closed)
export function openDialog(html) {
  closeMenus();
  document.querySelector('dialog.dlg')?.remove();
  const dlg = el('dialog', 'dlg', html);
  let typed = false;
  dlg.addEventListener('input', e => { if (e.isTrusted) typed = true; });
  dlg.addEventListener('pointerdown', e => { if (e.target === dlg && !typed) dlg.close(); });   // the press, not the click: selecting text may end outside; never what was typed
  let tap = null; dlg.addEventListener('click', e => { if (e.pointerType) tap = e; }, true);
  dlg.addEventListener('close', () => { if (tap) oneTap(tap); dlg.remove(); });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

// ask a yes/no question; resolves to true only for a press on `yes`.
// last: the final one of several prompts. Its button sits on the other side and wakes up after a moment, so tapping on through can't confirm it.
// what is typed into it survives a reload (now: also when nothing is typed yet)
export function keepDialog(dlg, what, now = false) {
  const fm = dlg.querySelector('form'), keep = () => { const on = [...fm.querySelectorAll('fieldset:disabled')]; on.forEach(f => { f.disabled = false; }); localStorage.dialog = JSON.stringify({ ...what, vals: Object.fromEntries(new FormData(fm)) }); on.forEach(f => { f.disabled = true; }); };
  fm.addEventListener('input', keep); fm.addEventListener('change', keep); fm.addEventListener('click', () => setTimeout(() => { if (dlg.isConnected && dlg.open && localStorage.dialog) keep(); }));
  dlg.addEventListener('close', () => localStorage.removeItem('dialog'));
  if (now) keep();
}
export function lostDialog() { const s = localStorage.dialog; localStorage.removeItem('dialog'); try { return s ? JSON.parse(s) : null; } catch { return null; } }
export function ask({ title, html = '', yes, last = false, good = false }) {
  return new Promise(resolve => {
    const no = '<button type="button" class="btn" data-no>Cancel</button>', go = `<button type="button" class="btn ${last ? 'btn-danger' : good ? 'good' : 'bad'}" data-yes${last ? ' disabled' : ''}>${yes}</button>`;
    const dlg = openDialog(`<h3>${title}</h3>${html}<div class="toolbar">${last ? no + go : go + no}</div>`);
    let answer = false;
    dlg.addEventListener('click', e => {
      if (e.target.closest('[data-yes]')) answer = true; else if (!e.target.closest('[data-no]')) return;
      dlg.close();
    });
    dlg.addEventListener('close', () => resolve(answer));
    dlg.querySelector('[data-no]').focus();
    if (last) setTimeout(() => { const b = dlg.querySelector('[data-yes]'); if (b) b.disabled = false; }, 900);
  });
}
