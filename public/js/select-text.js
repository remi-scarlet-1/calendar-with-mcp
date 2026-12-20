// Text selection stays inside the piece of text where it started (a title, a summary, a note…).
// Matches the selectable pieces in css/base.css.
const UNIT = '.sel-text, .ttl, .sub, .chip, .cl-v, #pane-body p, #pane-body li, .err, pre, code';
const elOf = n => (n?.nodeType === 1 ? n : n?.parentElement);

// a click outside the selected piece clears the selection (non-selectable areas don't do that by themselves)
document.addEventListener('mousedown', e => {
  const sel = getSelection();
  if (sel.isCollapsed || e.target.closest('input, textarea')) return;
  const unit = e.target.closest(UNIT);
  if (!unit || !unit.contains(sel.anchorNode)) sel.removeAllRanges();
});
// in rows, text looks clickable like the rest of the row; the text cursor appears only once you drag to select
document.addEventListener('mousedown', e => {
  if (e.button !== 0 || !e.target.closest('.row') || !e.target.closest(UNIT)) return;
  const x0 = e.clientX, y0 = e.clientY;
  const move = ev => { if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) > 4) document.body.classList.add('selecting'); };
  const up = () => { document.body.classList.remove('selecting'); removeEventListener('mousemove', move); removeEventListener('mouseup', up); };
  addEventListener('mousemove', move); addEventListener('mouseup', up);
});
document.addEventListener('selectionchange', () => {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed || elOf(sel.anchorNode)?.closest('input, textarea')) return;
  const unit = elOf(sel.anchorNode)?.closest(UNIT);
  if (!unit) { sel.removeAllRanges(); return; }
  if (unit.contains(sel.focusNode)) return;
  const forward = unit.compareDocumentPosition(sel.focusNode) & Node.DOCUMENT_POSITION_FOLLOWING;
  sel.extend(unit, forward ? unit.childNodes.length : 0);
});
