// Reusable UI pieces. Each returns HTML (to drop into a view) or wires one behaviour for the whole page.
import { h, el, svg, I, days, addDays, reducedMotion, phoneMedia } from './util.js';
import { S, api, short, load, fail, toast } from './core.js';
import { colgroup, colCount } from './columns.js';

// ── buttons ──
// kind: what it makes ('' an item; 'tag', 'contact', 'term' on Tags & contacts)
export const newButton = (kind = '', label = 'New item') => `<button class="btn btn-primary btn-ctl" data-new${kind ? `="${kind}"` : ''} title="${label} (N)">${I.plus}<span>${label}</span></button>`;

// drag handle of a sortable row: six dots
export const grip = () => `<span class="grip" title="Drag to reorder">${svg('<circle cx="9" cy="6" r="1.4"/><circle cx="15" cy="6" r="1.4"/><circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/><circle cx="9" cy="18" r="1.4"/><circle cx="15" cy="18" r="1.4"/>', 16, 0).replace('fill="none"', 'fill="currentColor"')}</span>`;

// ── tag chips ──
const dot = t => (t?.color ? `<span class="dot" style="background:${h(t.color)}"></span>` : '');
export const chip = key => { const t = S.tagMap[key]; return `<span class="chip">${dot(t)}${h(t?.label ?? key)}</span>`; };
export const tags = keys => `<div class="tags">${(keys ?? []).map(chip).join('')}</div>`;
export const tagDot = t => dot(t) || '<span class="dot none"></span>';

// ── the icon of what a row is about, in the item type icon's tinted square: to-dos, tags, contacts, glossary terms, chains ──
const REF_ICON = {
  todo: ['To-do', '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 12.2l2.4 2.4 4.6-4.8"/>'],
  tag: ['Tag', '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1.4 1.4 0 0 1 0 2l-6.5 6.5a1.4 1.4 0 0 1-2 0z"/><circle cx="8.3" cy="8.3" r="1.4"/>'],
  person: ['Person', '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20.5c1-4 4-5.8 7.5-5.8s6.5 1.8 7.5 5.8"/>'],
  org: ['Organisation', '<path d="M4 20.5V6.5l8-3 8 3v14"/><path d="M2.5 20.5h19M9 10h1M14 10h1M9 14h1M14 14h1M10.5 20.5v-3h3v3"/>'],
  term: ['Glossary term', '<path d="M5 4.5h11a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3z"/><path d="M5 16.5a3 3 0 0 1 3-3h11M9 8.5h6"/>'],
  token: ['MCP token', '<circle cx="8" cy="15" r="4"/><path d="M11 12l8.5-8.5M16 7l2.5 2.5M14 9l2 2"/>'],
  chain: ['Chain', '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v3a3 3 0 0 0 3 3h6a3 3 0 0 1 3 3"/>'],
};
export const refIcon = (k, small) => { const [label, d] = REF_ICON[k] ?? [k, '<circle cx="12" cy="12" r="4"/>']; return `<span class="kind kind-ref${small ? ' sm' : ''}" title="${h(label)}">${svg(d, 18, 1.8)}</span>`; };

// ── item type icon ──
export const KIND = {
  due: ['Deadline', '<path d="M12 3 L22 20 H2 Z"/><path d="M12 10v4"/><circle cx="12" cy="17" r=".6" fill="currentColor"/>'],
  event: ['Event', '<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4"/><rect x="7" y="13" width="4" height="4" rx=".8" fill="currentColor" stroke="none"/>'],
  result: ['Result', '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3.5 6.5 L12 13 L20.5 6.5"/>'],
  aim: ['Aim', '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor"/>'],   // a date the user set themselves
};
export const kindIcon = (k, small) => {
  const [label, d] = KIND[k] ?? [k, '<circle cx="12" cy="12" r="4"/>'];
  return `<span class="kind kind-${h(k)}${small ? ' sm' : ''}" title="${h(label)}">${svg(d, 18, 1.8)}</span>`;
};

// ── states ──
export const ST_LABEL = { open: 'Open', waiting: 'Waiting', done: 'Done', missed: 'Missed', dropped: 'Dropped' };
const ST_ICON = {
  open: '<circle cx="12" cy="12" r="8"/>',
  waiting: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 2"/>',
  done: '<circle cx="12" cy="12" r="8"/><path d="M8.5 12.2l2.4 2.4 4.6-4.8"/>',
  missed: '<circle cx="12" cy="12" r="8"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/>',
  dropped: '<circle cx="12" cy="12" r="8"/><path d="M7 17L17 7"/>',
};
export const stIcon = st => svg(ST_ICON[st] ?? ST_ICON.open, 16, 1.9);
// waiting is not stored: an open item with an open wait shows as waiting
export const shownState = it => (it.state === 'open' && it.wait_id ? 'waiting' : it.state);
// the state a list row shows: missed (derived by the server), a series date's own record, else the item's
export const rowState = i => (i.missed && !(S.itemMap[i.id]?.wait_id && !S.itemMap[i.id].unit) ? 'missed' : S.itemMap[i.id]?.unit ? (i.occurrence ?? 'open') : shownState(S.itemMap[i.id] ?? i));
// status pill; date = the date of a repeating item it stands for (those have a state per date)
export const statusPill = (id, st, date) => `<button class="stpill st-${h(st)}" data-menu data-status="${h(id)}|${date ?? ''}|${h(st)}" title="${date ? 'This date: ' : ''}${ST_LABEL[st] ?? h(st)}. Click to change (S)">${stIcon(st)}<span>${ST_LABEL[st] ?? h(st)}</span></button>`;

// ── forms in the details pane ──
// one labelled row of a card: a label column, then the value
export const frow = (label, html, cls = '') => `<div class="frow ${cls}"><span class="flabel">${label}</span><div class="fval">${html}</div></div>`;
// one segmented choice (radio buttons that look like a switch); opts: [value, label, icon html?]
export const segRadio = (name, cur, opts) => `<div class="seg" role="radiogroup">${opts.map(([v, label, icon = '']) =>
  `<label${v === cur ? ' class="on"' : ''}><input type="radio" name="${name}" value="${h(v)}" ${v === cur ? 'checked' : ''}>${icon}<span>${label}</span></label>`).join('')}</div>`;

// A text field as tall as its text, so long entries are read and edited whole (also on a phone, where nothing can be
// dragged larger). line: one line of text that wraps; Enter saves the form instead of breaking it.
export const growField = (name, value, { cls = '', attrs = '', line = true } = {}) => `<textarea name="${name}" rows="1" class="grow${line ? ' one-line' : ''} ${cls}" ${attrs}>${h(value)}</textarea>`;
export function growAll(root = document) {
  const pane = document.querySelector('#pane-body'), top = pane?.scrollTop;
  for (const t of root.querySelectorAll('textarea.grow')) { t.style.height = 'auto'; t.style.height = t.scrollHeight + t.offsetHeight - t.clientHeight + 'px'; }
  if (pane && pane.scrollTop !== top) pane.scrollTop = top;   // measuring makes the page shorter for a moment
}
document.addEventListener('input', e => {
  const t = e.target; if (!t.matches?.('textarea.grow')) return;
  if (t.matches('.one-line') && /[\r\n]/.test(t.value)) { const at = t.selectionStart; t.value = t.value.replace(/\s*[\r\n]+\s*/g, ' '); t.setSelectionRange(at, at); }   // pasted lines
  growAll(t.parentNode); if (!t.matches('.one-line')) seeCaret(t);
}, true);
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.isComposing || !e.target.matches?.('textarea.one-line')) return;
  e.preventDefault();
  if (phoneMedia.matches) { const all = [...e.target.form.querySelectorAll('textarea.one-line')], next = all[all.indexOf(e.target) + 1]; if (next) next.focus(); else e.target.blur(); }   // a phone's Return goes on to the next field
  else e.target.form?.requestSubmit();
});
// a long text grows on below the save bar (and a phone's keyboard): keep the line being typed in sight
function seeCaret(t) {
  const pane = document.querySelector('#pane-body'); if (!pane?.contains(t)) return;
  const m = t.cloneNode(); m.removeAttribute('name'); m.value = t.value.slice(0, t.selectionEnd); m.style.cssText = `position:absolute;visibility:hidden;width:${t.offsetWidth}px;height:0`;
  t.after(m); const y = t.getBoundingClientRect().top + m.scrollHeight; m.remove();
  const v = window.visualViewport, foot = pane.querySelector('.ed-foot')?.getBoundingClientRect().top ?? innerHeight, limit = Math.min(foot, v ? v.offsetTop + v.height : innerHeight) - 8;
  if (y > limit) pane.scrollTop += y - limit;
}
let growW = 0;
new ResizeObserver(([e]) => { const w = e.contentRect.width; if (w !== growW) { growW = w; growAll(); } }).observe(document.querySelector('#pane-body'));

// ── the "what" cell of every item row: title, marks, summary, waiting line ──
export function whatCell(i) {
  const it = S.itemMap[i.id] ?? i, pend = S.pendingBy[it.id];
  return `<span class="ttl">${h(it.title)}</span>${it.draft ? '<span class="mark-draft">Draft</span>' : ''}${pend && !it.draft ? `<span class="mark-review" title="${pend.length} agent change(s) to review">●</span>` : ''}${it.summary ? `<div class="sub">${h(it.summary)}</div>` : ''}${waitLine(it)}`;
}
// a series that changes from a day on is two items: the old one, which ends, and one of the same name that goes on
const alike = (a, b) => { const [x, y] = [a, b].map(i => ` ${i.title.trim().toLowerCase()} `); return x.includes(y) || y.includes(x); };
const follows = (x, it) => x.id !== it.id && x.unit && it.unit && x.until_date && it.at_date > x.until_date && days(it.at_date, x.until_date) <= 62 && alike(x, it);
export const goesOnFrom = it => (it ? S.data.items.find(x => follows(x, it)) : undefined);
export const goesOnAs = it => (it ? S.data.items.find(x => follows(it, x)) : undefined);
// rejecting the one that goes on: the end that the agent gave the old one is taken back with it, or nothing would follow
export async function endedFor(it) {
  const old = goesOnFrom(it); if (!old) return { html: '', seqs: [] };
  const seqs = (await api(`/api/items/${old.id}`)).pending_changes.filter(c => c.table === 'recurrences' && c.diff?.until_date).flatMap(c => c.seqs ?? [c.seq]);
  return { seqs, html: seqs.length ? `<p>#${old.id} was ended on ${short(old.until_date)} for it. That is taken back too, so it goes on as before.</p>` : `<p>#${old.id} still ends on ${short(old.until_date)}: no dates come after that.</p>` };
}
function waitLine(it) {
  if (!it.wait_id || it.state !== 'open') return '';
  const t = S.data.today, n = days(t, it.wait_since);
  const fu = it.wait_follow_up_on <= t ? `<b class="fu-due">follow up ${it.wait_follow_up_on === t ? 'today' : `was ${short(it.wait_follow_up_on)}`}</b>` : `follow up ${short(it.wait_follow_up_on)}`;
  return `<div class="sub wait"><span class="on">Waiting on ${h(it.wait_contact)}</span><span class="fu"><i> · </i>${fu}</span><span class="since"><i> · </i>${n === 0 ? 'since today' : `for ${n} d`}</span>${it.wait_note ? `<span class="wnote"><i> · </i>${h(it.wait_note)}</span>` : ''}</div>`;
}

// ── list table: the one list every item tab uses (Schedule, To-dos) ──
// cols: the column set in columns.js; head: the <th> cells; groups: [{ label?, rows: [cells html, attrs] }].
// labelled: the groups carry labels, so an empty list leaves a label's height above its message (it appears where the first row would).
// A group's wk (a week's Monday) is put on its label row as data-wk, its key as data-group, so a view can scroll to it. lead: html above the rows (inside the scroller).
// Each group is one rounded card; a label (Schedule's weeks) sits above its card, an unlabelled group gets half that space. The header table and the
// scrolling rows share the same columns, so they line up.
export function listTable({ cols, cls = '', head, groups, labelled = false, empty, lead = '', foot = '' }) {
  const n = colCount(cols);
  const body = groups.filter(g => g.rows.length || g.keep).map(g => (g.label ? `<tr class="group"${g.wk ? ` data-wk="${g.wk}"` : ''}${g.key ? ` data-group="${g.key}"` : ''}><td colspan="${n}">${g.label}</td></tr>` : `<tr class="group gap"><td colspan="${n}"></td></tr>`) +
    g.rows.map((r, ix) => `<tr class="row${ix === 0 ? ' g-first' : ''}${ix === g.rows.length - 1 ? ' g-last' : ''}${r.cls ? ' ' + r.cls : ''}"${r.attrs ?? ''}>${r.cells}</tr>`).join('')).join('');
  const table = inner => `<table class="list ${cls}" data-cols="${cols}">${colgroup(cols)}${inner}</table>`;
  return `<div class="list-head">${table(`<thead><tr>${head}</tr></thead>`)}</div>
    <div class="list-scroll">${lead}${table(`<tbody>${body || `${labelled ? `<tr class="group"><td colspan="${n}">&nbsp;</td></tr>` : `<tr class="group gap"><td colspan="${n}"></td></tr>`}<tr><td colspan="${n}" class="sub empty">${empty}</td></tr>`}</tbody>`)}${foot}</div>`;
}
// a group's first and last row carry the card's rounded corners (again after rows moved); groups are split by label rows
export const regroup = tbody => tbody.querySelectorAll(':scope > tr.row').forEach(r => {
  r.classList.toggle('g-first', !r.previousElementSibling?.matches('tr.row'));
  r.classList.toggle('g-last', !r.nextElementSibling?.matches('tr.row'));
});
// Schedule's week labels, shared by every list grouped by week
export const weekLabel = (wk, mon) => (wk < mon ? `Earlier – Week of ${short(wk)}` : wk === mon ? 'This week' : wk === addDays(mon, 7) ? 'Next week' : `Week of ${short(wk)}`);
// day labels of the lists grouped by day (Review, Changes): Today, Yesterday, Fri 18 Dec
export const dayLabel = d => { const t = S.data.today; return d === t ? 'Today' : d === addDays(t, -1) ? 'Yesterday' : short(d, true); };

// "↑ Top" floats at the bottom of a long list as soon as you are off its top; a click glides back up
export const topPill = title => `<button class="btn float-pill" data-to-top hidden title="${h(title)}">↑ Top</button>`;
document.addEventListener('scroll', () => { const b = document.querySelector('#view [data-to-top]'); if (b) b.hidden = listScroller().scrollTop <= 2; }, { capture: true, passive: true });
document.addEventListener('click', e => { if (e.target.closest('[data-to-top]')) glideTo(listScroller(), 0); });

// ── scrolling a list: its rows scroll on their own on a desktop, with the whole page on a phone ──
export const listScroller = () => { const sc = document.querySelector('#view > .list-scroll'); return sc && getComputedStyle(sc).overflowY !== 'visible' ? sc : document.scrollingElement; };
// how far below the scroller's top edge an element is
// (the page itself scrolls on a phone: there the sticky top bar covers its top, so measure from below the bar)
export const offsetIn = (el, sc) => el.getBoundingClientRect().top - (sc === document.scrollingElement ? stuckBottom() : sc.getBoundingClientRect().top);
// the lower edge of what stays put at the top of the page: the top bar, and on a phone the control bar under it
const stuckBottom = () => Math.max(...[document.querySelector('header'), document.querySelector('#ctl:not([hidden])')]
  .filter(e => e && getComputedStyle(e).position === 'sticky').map(e => e.getBoundingClientRect().bottom), 0);
// the height the bottom tab bar covers on a phone held upright
const TABBAR = () => { const n = document.querySelector('nav'), r = n.getBoundingClientRect(); return getComputedStyle(n).position === 'fixed' && r.width > r.height ? r.height : 0; };
// a quick glide of our own (the browser's smooth scroll is slow and can't be timed), instant with reduced motion
// One at a time: a new glide, or the user's own wheel or finger, ends the one under way (done runs either way).
export const GLIDE_MS = 240;
let gliding = null;
const stopGlide = () => { const g = gliding; gliding = null; g?.done?.(); };
for (const type of ['wheel', 'touchstart']) addEventListener(type, stopGlide, { passive: true, capture: true });
export function glideTo(sc, top, done) {
  stopGlide();
  top = Math.max(0, Math.min(top, sc.scrollHeight - sc.clientHeight));
  if (reducedMotion()) { sc.scrollTop = top; done?.(); return; }
  const me = gliding = { done }, y0 = sc.scrollTop, dy = top - y0, t0 = performance.now();
  const step = now => {
    if (gliding !== me) return;
    const p = Math.max(0, Math.min(1, (now - t0) / GLIDE_MS));
    sc.scrollTop = y0 + dy * (1 - (1 - p) ** 3);   // ease out
    if (p < 1) requestAnimationFrame(step); else stopGlide();
  };
  requestAnimationFrame(step);
}
// glide so the element is the top line of the list
export const glideToEl = (el, done) => { const sc = listScroller(); glideTo(sc, sc.scrollTop + offsetIn(el, sc), done); };

// ── drag to reorder: a row matching `rows` is picked up by its .grip and follows the pointer; the rows it
// passes slide out of its way. On release it lands in the gap, then save(rows in their new order, the moved row) runs.
// Rows with a data-host move only among those with the same one (the undated steps below one row of Schedule).
// Pointer events, not the browser's drag and drop, so there is no ghost image of the row.
export function sortable(rows, save, moved) {
  document.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const row = e.target.closest('.grip')?.closest(rows); if (!row) return;
    e.preventDefault();
    const set = [...row.parentNode.children].filter(r => r.matches(rows) && r.dataset.host === row.dataset.host);
    const from = set.indexOf(row), h = row.getBoundingClientRect().height;
    const mids = set.map(r => { const b = r.getBoundingClientRect(); return b.top + b.height / 2; });
    const scroller = row.closest('#pane-body') ?? listScroller(), scroll0 = scroller?.scrollTop ?? 0, y0 = e.clientY, yDown = y0;                                        // it scrolls only the way the row is dragged
    let to = from, dy = 0, raf = 0;
    const place = () => {
      dy = e.clientY - y0 + ((scroller?.scrollTop ?? 0) - scroll0);
      row.style.transform = `translateY(${dy}px)`;
      const mid = mids[from] + dy;
      to = from;
      set.forEach((r, k) => { if (k < from && mid < mids[k]) to = Math.min(to, k); if (k > from && mid > mids[k]) to = Math.max(to, k); });
      set.forEach((r, k) => { if (r !== row) r.style.transform = k > from && k <= to ? `translateY(${-h}px)` : k < from && k >= to ? `translateY(${h}px)` : ''; });
    };
    // near the top or bottom edge of the list, keep scrolling while the pointer rests there
    const edge = () => {
      if (scroller) {
        const page = scroller === document.scrollingElement, b = scroller.getBoundingClientRect();
        const top = page ? stuckBottom() : b.top, bottom = page ? innerHeight - TABBAR() : b.bottom;
        // only while there is still a row of its own list that way
        const d = e.clientY < top + 40 && e.clientY < yDown - 6 && set[0].getBoundingClientRect().top < top ? -8 : e.clientY > bottom - 40 && e.clientY > yDown + 6 && set.at(-1).getBoundingClientRect().bottom > bottom ? 8 : 0;
        if (d) { scroller.scrollTop += d; place(); }
      }
      raf = requestAnimationFrame(edge);
    };
    const move = ev => { e = ev; place(); };
    const up = async () => {
      cancelAnimationFrame(raf);
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      document.body.classList.remove('sorting');
      // a drag is not a click: the click that follows the release must not select the row
      if (Math.abs(dy) > 3) {
        const eat = ev => ev.stopPropagation();
        addEventListener('click', eat, { capture: true, once: true });
        setTimeout(() => removeEventListener('click', eat, { capture: true }));   // no click came: never eat a later one
      }
      // settle into the gap: the height of the rows it passed
      const height = rs => rs.reduce((a, r) => a + r.getBoundingClientRect().height, 0);
      row.classList.add('landing');
      row.style.transform = `translateY(${to > from ? height(set.slice(from + 1, to + 1)) : -height(set.slice(to, from))}px)`;
      await new Promise(r => setTimeout(r, reducedMotion() ? 0 : 140));
      // then, in one step with no transitions on, put it there for real: the next frame shows the final order
      set.forEach(r => { r.classList.remove('sliding', 'dragging', 'landing'); r.style.transform = ''; });
      if (to !== from) set[to].parentNode.insertBefore(row, to > from ? set[to].nextSibling : set[to]);
      moved?.(row.parentNode);
      if (to === from) return;
      const said = row.querySelector('.ttl, .ltext')?.textContent.trim();
      try { await save([...row.parentNode.children].filter(r => r.matches(rows) && r.dataset.host === row.dataset.host), row); toast(said ? `Moved ${said.length > 28 ? said.slice(0, 26).trimEnd() + '…' : said}` : 'Moved'); } catch (err) { fail(err); }
      await load();
    };
    // the lifted row is a card of its own; the rows left behind close up into one card (rounded first and last)
    const others = set.filter(r => r !== row);
    const top = set[0].classList.contains('g-first'), bottom = set.at(-1).classList.contains('g-last');
    others.forEach((r, k) => { r.classList.toggle('g-first', top && k === 0); r.classList.toggle('g-last', bottom && k === others.length - 1); });
    others.forEach(r => r.classList.add('sliding'));
    row.classList.add('dragging'); document.body.classList.add('sorting');
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
    raf = requestAnimationFrame(edge);
  });
}

// ── menus (popovers): one open at a time; placed under their anchor; closed by outside click, Escape, scroll ──
export const closeMenus = () => document.querySelectorAll('.menu').forEach(m => { m.anchor?.classList.remove('menu-open'); m.remove(); });
// key: the same key again toggles the menu closed
export function menu(anchor, { cls = '', html, key }) {
  const cur = document.querySelector('.menu');
  closeMenus();
  if (cur && key != null && cur.dataset.key === key) return null;
  const m = el('div', `menu ${cls}`, html); m.dataset.key = key ?? '';
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  m.style.top = Math.min(r.bottom + 6, innerHeight - m.offsetHeight - 8) + 'px';
  document.querySelector('#toast').hidden = true;                      // it may lie over what is to be tapped next
  m.style.left = Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8)) + 'px';
  m.anchor = anchor; anchor.classList.add('menu-open');
  return m;
}
// by keyboard: the arrow keys walk through the open menu, Enter or Space picks, Escape or Tab goes back to where it opened
document.addEventListener('keydown', e => {
  const m = document.querySelector('.menu'); if (!m || !['ArrowDown', 'ArrowUp', 'Tab', 'Escape'].includes(e.key)) return;
  const all = [...m.querySelectorAll('button')], at = all.indexOf(document.activeElement), inside = m.contains(document.activeElement);
  if (e.key === 'Tab' || e.key === 'Escape') { if (inside || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); closeMenus(); m.anchor.focus(); } return; }
  e.preventDefault(); e.stopPropagation();
  all[at < 0 ? (e.key === 'ArrowDown' ? 0 : all.length - 1) : (at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
}, true);
document.addEventListener('mousedown', e => { if (!e.target.closest('.menu, [data-menu]')) closeMenus(); });
// a quick second tap must not hit what lies under a menu or dialog that has just closed
let quiet = 0;
export const oneTap = e => { if (e?.pointerType === 'touch') quiet = Date.now() + 400; };
addEventListener('click', e => { if (Date.now() < quiet && !e.target.closest?.('dialog, #toast')) { e.stopPropagation(); e.preventDefault(); } }, true);
addEventListener('resize', () => { if (document.querySelector('.menu') && document.activeElement?.type !== 'date') closeMenus(); });   // turned: its place is somewhere else now
// with a finger the tap that closes a menu does nothing else
document.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'touch' || !document.querySelector('.menu') || e.target.closest('.menu, [data-menu], #tabs')) return;
  const eat = ev => { ev.stopPropagation(); ev.preventDefault(); };
  addEventListener('click', eat, { capture: true, once: true });
  setTimeout(() => removeEventListener('click', eat, { capture: true }), 700);
}, true);
// scrolled away by hand (not by a list that redraws after a pick)
for (const type of ['wheel', 'touchmove']) addEventListener(type, e => { if (!e.target.closest?.('.menu')) closeMenus(); }, { capture: true, passive: true });

// ── row click: the selection colour grows out of the click point (CSS paints it, see .row.rippling) ──
export function ripple(row, e) {
  if (reducedMotion()) return;
  const r = row.getBoundingClientRect();
  const far = Math.hypot(Math.max(e.clientX - r.left, r.right - e.clientX), Math.max(e.clientY - r.top, r.bottom - e.clientY));
  row.style.setProperty('--rx', e.clientX + 'px'); row.style.setProperty('--ry', e.clientY + 'px'); row.style.setProperty('--rmax', far + 'px');
  row.classList.remove('rippling'); void row.offsetWidth; row.classList.add('rippling');
  row.addEventListener('animationend', () => row.classList.remove('rippling'), { once: true });
}
