// List table layout: fixed columns, the resizable Tags column, tags that fit in two lines, the header
// table lined up with the scrolling rows.
import { $ } from './util.js';
import { menu } from './ui.js';

// px widths; null = shares the rest. WHAT has priority over the second shared column (TAGS, or a list's changes): that
// one gets a share (ratio) of the flexible space, never more than leaves WHAT its minimum, and is the one you resize.
const COLS = {
  agenda: { kind: 52, date: 120, in: 64, what: null, lane: 0, tags: null, status: 140 },   // lane: Chains (sized by chains.js), against the Tags divider
  search: { kind: 52, date: 112, what: null, tags: null, status: 140 },
  todos: { grip: 32, what: null, tags: null, status: 140 },
  review: { kind: 52, when: 76, what: null, diff: null, act: 196 },
  changes: { when: 64, who: 96, what: null, diff: null },
  tags: { grip: 32, what: null, uses: 150, status: 140 },
  contacts: { kind: 52, what: null, waits: 240 },
  glossary: { term: 150, what: null, tags: null },
  tokens: { kind: 52, what: null, created: 140, status: 140 },
};
// the resizable column: the second one that shares the rest (none in a list with only WHAT flexible)
const side = name => Object.keys(COLS[name]).filter(k => COLS[name][k] === null)[1];
const WHAT_MIN = 280, MIN = { review: 150, changes: 200 }, TAGS_MIN = 76, TAGS_RATIO = 0.42;     // TAGS_MIN still fits the "…" chip
const RATIO = { review: 0.55, changes: 0.55, glossary: 0.25 };   // lists whose second column starts with another share
const width = (name, k) => SET[name]?.[k] ?? COLS[name][k];   // a fixed width, or the one set while the app runs
const SET = {};
export const colgroup = name => `<colgroup>${Object.keys(COLS[name]).map(k => `<col data-c="${k}"${width(name, k) != null ? ` style="width:${width(name, k)}px"` : ''}>`).join('')}</colgroup>`;
export const colCount = name => Object.keys(COLS[name]).length;
const saved = name => JSON.parse(localStorage['cols.' + name] ?? '{}');
const flexAvail = t => t.clientWidth - Object.keys(COLS[t.dataset.cols]).reduce((s, k) => s + (width(t.dataset.cols, k) || 0), 0);
// a fixed column whose width depends on what is shown (Schedule's chain lanes)
export function setColWidth(name, k, px) {
  if (width(name, k) === px) return;
  (SET[name] ??= {})[k] = px;
  document.querySelectorAll(`table[data-cols="${name}"] col[data-c="${k}"]`).forEach(c => { c.style.width = px + 'px'; });
  fitCols();
}
const clampTags = (w, avail, name) => Math.max(TAGS_MIN, Math.min(w, avail - (MIN[name] ?? WHAT_MIN)));

function fitCols() {
  document.querySelectorAll('table[data-cols]').forEach(t => {
    const avail = flexAvail(t), c = t.querySelector(`col[data-c="${side(t.dataset.cols)}"]`);
    if (avail > 0 && c) c.style.width = clampTags(Math.round(avail * (saved(t.dataset.cols).tagsRatio ?? RATIO[t.dataset.cols] ?? TAGS_RATIO)), avail, t.dataset.cols) + 'px';
  });
  fitTags();
  alignTex();
  document.dispatchEvent(new Event('columns'));   // for whatever is drawn over the columns (Schedule's chains)
}
// draft rows: each cell paints its own piece of the stripes, starting at its own left edge; shifting every piece by
// the cell's offset makes them one pattern across the row (it moves with the row, so a lifted row stays whole too)
function alignTex() {
  document.querySelectorAll('#view tr.row.draft').forEach(row => {
    const x0 = row.getBoundingClientRect().left;   // exact (fractional) positions: a rounded one leaves a hairline seam
    for (const td of row.children) td.style.setProperty('--cx', (td.getBoundingClientRect().left + td.clientLeft - x0) + 'px');
  });
}
// tags wrap to at most two lines; whatever doesn't fit goes behind a "+n" chip that opens them all
// (on the slim row of an undated step everything but its main tag, however wide the column is)
const overflows = el => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
function fitTags() {
  document.querySelectorAll('.list-scroll td.c-tags .tags').forEach(box => {
    box.querySelector('.more')?.remove();
    const chips = [...box.children]; chips.forEach(c => { c.hidden = false; c.classList.remove('cut'); });
    const slim = chips.length > 1 && !!box.closest('tr.step');
    if (!slim && !overflows(box)) return;
    const more = Object.assign(document.createElement('span'), { className: 'chip more', textContent: '…' });
    more.dataset.menu = 'tags';
    box.append(more);
    // greedy: keep every chip that still fits next to the "…" (a shorter later tag may fit where a long one didn't)
    chips.forEach(c => { c.hidden = true; });
    const hid = [];
    for (const c of chips) { c.hidden = false; if ((slim && c !== chips[0]) || overflows(box)) { c.hidden = true; hid.push(c.textContent); } }
    // not even one fits: the first one shortened, rather than nothing but a number
    if (hid.length === chips.length) { chips[0].hidden = false; chips[0].classList.add('cut'); hid.shift(); }
    more.textContent = `+${hid.length}`; more.hidden = !hid.length; more.title = hid.join(', ');
  });
}
document.addEventListener('click', e => {
  const more = e.target.closest('.chip.more'); if (!more) return;
  const html = [...more.parentElement.querySelectorAll('.chip:not(.more)')].map(c => { const x = c.cloneNode(true); x.hidden = false; return x.outerHTML; }).join('');
  menu(more, { cls: 'tagmenu', html, key: 'more:' + (more.closest('[data-id]')?.dataset.id ?? '') });
});

// the column header sits outside the scrolling rows: pad it by the rows' scrollbar width so columns line up
function syncScrollbar() {
  const sc = document.querySelector('.list-scroll');
  if (sc) document.documentElement.style.setProperty('--sbw', (sc.offsetWidth - sc.clientWidth) + 'px');
}
addEventListener('resize', syncScrollbar);
document.body.addEventListener('transitionend', e => { if (e.target === document.body) syncScrollbar(); });
new ResizeObserver(() => fitCols()).observe($('#view'));
// header shadow only while rows are scrolled under it
document.addEventListener('scroll', e => {
  const t = e.target;
  if (t.classList?.contains('list-scroll')) t.parentElement.classList.toggle('scrolled', t.scrollTop > 2);
  else if (t.id === 'pane-body') t.parentElement.classList.toggle('scrolled', t.scrollTop > 2);   // same shadow under the pane's header
}, true);

export function afterRender(root) {
  root.querySelectorAll('table[data-cols] th[data-grip]').forEach(th => { if (!th.querySelector('.col-grip')) th.insertAdjacentHTML('beforeend', '<span class="col-grip" title="Drag to resize · double-click to reset"></span>'); });
  syncScrollbar();
  fitCols();
}

// drag a grip: resize the Tags column, or a list's second shared one (the grip sits on What's right edge, so it moves the other way)
document.addEventListener('mousedown', e => {
  const grip = e.target.closest('.col-grip'); if (!grip) return;
  e.preventDefault();
  const table = grip.closest('table'), name = table.dataset.cols;
  const col = table.querySelector(`col[data-c="${side(name)}"]`); if (!col) return;
  const start = e.clientX, w0 = col.getBoundingClientRect().width || parseFloat(col.style.width), avail = flexAvail(table);
  const twins = [...document.querySelectorAll(`table[data-cols="${name}"] col[data-c="${side(name)}"]`)];
  document.body.classList.add('resizing', 'resizing-col');
  const rows = document.querySelector('.list-scroll') ?? table;
  const top = Math.max(0, table.getBoundingClientRect().top), bottom = Math.min(innerHeight, rows.getBoundingClientRect().bottom);
  const guide = Object.assign(document.createElement('div'), { className: 'col-guide' });
  guide.style.top = top + 'px'; guide.style.height = (bottom - top) + 'px';
  const place = () => { guide.style.left = (grip.getBoundingClientRect().left + grip.offsetWidth / 2 - 1) + 'px'; };
  document.body.append(guide); place();
  const move = ev => { const w = clampTags(Math.round(w0 - (ev.clientX - start)), avail, name) + 'px'; twins.forEach(c => { c.style.width = w; }); place(); alignTex(); document.dispatchEvent(new Event('columns')); };
  const up = () => {
    guide.remove(); document.body.classList.remove('resizing', 'resizing-col');
    removeEventListener('mousemove', move); removeEventListener('mouseup', up);
    localStorage['cols.' + name] = JSON.stringify({ tagsRatio: parseFloat(col.style.width) / avail });
    fitCols();
  };
  addEventListener('mousemove', move); addEventListener('mouseup', up);
});
document.addEventListener('dblclick', e => {
  const grip = e.target.closest('.col-grip'); if (!grip) return;
  delete localStorage['cols.' + grip.closest('table').dataset.cols];
  fitCols();
});
