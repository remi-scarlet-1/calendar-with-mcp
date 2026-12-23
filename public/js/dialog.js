// Dialogs: one open at a time. A press on the backdrop or Escape closes it.
import { el } from './util.js';
import { closeMenus } from './ui.js';

// html goes into the dialog as it is; returns the dialog (it removes itself once closed)
export function openDialog(html) {
  closeMenus();
  document.querySelector('dialog.dlg')?.remove();
  const dlg = el('dialog', 'dlg', html);
  dlg.addEventListener('pointerdown', e => { if (e.target === dlg) dlg.close(); });   // the press, not the click: selecting text may end outside
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

// ask a yes/no question; resolves to true only for a press on `yes`.
// last: the final one of several prompts. Its button sits on the other side and wakes up after a moment, so tapping on through can't confirm it.
export function ask({ title, html = '', yes, last = false }) {
  return new Promise(resolve => {
    const no = '<button type="button" class="btn" data-no>Cancel</button>', go = `<button type="button" class="btn ${last ? 'btn-danger' : 'bad'}" data-yes${last ? ' disabled' : ''}>${yes}</button>`;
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
