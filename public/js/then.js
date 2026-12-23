// "Then" in the new-item form: the later steps, a numbered row each with its type. The last row is always an empty one to
// go on typing in; Return goes to it, Backspace in an empty row removes it, pasted lines become a row each.
import { h } from './util.js';
import { KIND, kindIcon, growField, menu, closeMenus } from './ui.js';

export const thenRow = (kind = 'aim', title = '') => `<div class="lrow then-row"><button type="button" class="then-kind" data-menu data-kind="${h(kind)}" tabindex="-1" title="Type: ${h(KIND[kind][0])}. Click to change">${kindIcon(kind, true)}</button>${growField('step', title, { attrs: 'maxlength="200" placeholder="What comes after this?" enterkeyhint="next"' })}</div>`;
const rows = box => [...box.querySelectorAll('.then-row')];
export const thenSteps = box => rows(box).map(r => ({ title: r.querySelector('textarea').value.trim(), kind: r.querySelector('.then-kind').dataset.kind })).filter(s => s.title);

export function wireThen(box) {
  const field = r => r.querySelector('textarea');
  const tidy = () => { const last = rows(box).at(-1); if (!last || field(last).value.trim()) box.insertAdjacentHTML('beforeend', thenRow()); rows(box).forEach((r, k) => { r.dataset.n = field(r).value.trim() ? k + 1 : ''; field(r).placeholder = k ? 'And then?' : 'What comes after this?'; }); };
  box.addEventListener('input', tidy); tidy();
  box.addEventListener('keydown', e => {
    if (!e.target.matches('textarea') || e.isComposing) return;
    const all = rows(box), at = all.indexOf(e.target.closest('.then-row'));
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault(); e.stopPropagation();
      if (all[at + 1]) field(all[at + 1]).focus(); else e.target.blur();
    } else if (e.key === 'Backspace' && !e.target.value && all.length > 1 && at > 0) {
      e.preventDefault(); if (at < all.length - 1) all[at].remove();
      const f = field(all[at - 1]); f.focus(); f.setSelectionRange(f.value.length, f.value.length); tidy();
    }
  });
  box.addEventListener('paste', e => {
    const lines = (e.clipboardData?.getData('text') ?? '').split(/[\r\n]+/).map(l => l.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, '')).filter(Boolean); if (lines.length < 2 || !e.target.matches('textarea')) return;
    e.preventDefault();
    const r = e.target.closest('.then-row'), kind = r.querySelector('.then-kind').dataset.kind;
    e.target.setRangeText(lines[0], e.target.selectionStart, e.target.selectionEnd, 'end');
    r.insertAdjacentHTML('afterend', lines.slice(1).map(l => thenRow(kind, l)).join(''));
    e.target.dispatchEvent(new Event('input', { bubbles: true }));
  });
  box.addEventListener('click', e => {
    const b = e.target.closest('.then-kind'); if (!b) return;
    const m = menu(b, { key: 'then' + rows(box).indexOf(b.closest('.then-row')), html: Object.entries(KIND).map(([k, [label]]) => `<button type="button" data-kind="${k}"${k === b.dataset.kind ? ' class="cur"' : ''}>${kindIcon(k, true)}<span>${h(label)}</span></button>`).join('') });
    m?.addEventListener('click', ev => {
      const k = ev.target.closest('[data-kind]')?.dataset.kind; if (!k) return;
      closeMenus(); b.dataset.kind = k; b.title = `Type: ${KIND[k][0]}. Click to change`; b.innerHTML = kindIcon(k, true); field(b.closest('.then-row')).focus();
    });
  });
}
