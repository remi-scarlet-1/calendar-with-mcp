// Chains on Schedule: the steps of one process (commitments with the same schedules.chain_id, in their order) drawn
// as git-style lanes in a narrow column against the What | Tags divider: the first lane sits next to the divider and
// each further one adds a lane to its left.
// One lane per chain that has a step on screen, side by side while their dates overlap; a lane is free again once
// its chain has ended. Open steps are rings, done or dropped ones filled dots.
// The line is solid as far as every step is finished and dashed after that: where the chain is heading. Where a filter
// hides a step, the line breaks off briefly and picks up again; a step outside the loaded weeks pulls the line to
// the top or bottom edge of the list. A chain with nothing on screen (or one step with nothing to link to) is not drawn
// and takes no lane.
// Each chain takes the colour of its main tag, and its name when it has none of its own. Always shown on a desktop.
// Clicking a chain's line filters Schedule to that chain (a chip in the bar, Escape, Clear filters or the same line
// again undo it); clicking a step opens it.
import { S } from './core.js';
import { isDesktop } from './util.js';
import { setColWidth } from './columns.js';

const LANE = 14, PAD = 8, R = 4.5, GAP = 7, CAP = 4, STUB = 12, NS = 'http://www.w3.org/2000/svg';
// the chain filter: Schedule listens for this and shows only that chain's steps (null: all again)
export const filterChain = chainId => document.dispatchEvent(new CustomEvent('chainfilter', { detail: chainId }));
const radius = p => (p.item.at_date || p.item.is_next || p.item.closed_day ? R : 3);   // an undated step still to come is a smaller one
const closed = i => i.state === 'done' || i.state === 'dropped';
// a chain's steps (items with this chain_id), in their order; some may have no date yet
export const chainSteps = chainId => S.data.items.filter(i => i.chain_id === chainId).sort((a, b) => a.chain_pos - b.chain_pos || a.id - b.id);
// what a chain is called: its own name, else its main tag's label + "chain"; and the tag that colours it
export function chainLabel(chainId) {
  const tag = mainTag(chainSteps(chainId)), own = S.data.chains.find(c => c.id === chainId)?.name;
  return { name: own ?? (tag ? `${tag.label} chain` : 'Chain'), own: own ?? null, tag };
}

// chains: every chain with its steps in order
function chains() {
  return S.data.chains.map(c => {
    const items = chainSteps(c.id);
    const next = items.findIndex(i => !closed(i));
    return { id: c.id, items, color: mainColor(items), lastDone: (next < 0 ? items.length : next) - 1 };
  }).filter(c => c.items.length);
}
// lanes for the chains on screen: earliest first, each into the first lane that is free above it
function assignLanes(list) {
  const ends = [];
  for (const c of list.sort((a, b) => a.from - b.from)) {
    let k = ends.findIndex(e => e < c.from); if (k < 0) k = ends.length;
    ends[k] = c.to; c.lane = k;
  }
  return ends.length;
}
// the main tag: the first tag (in the tag order) that every step carries and that has a colour; else the most common one
const mainColor = items => mainTag(items)?.color ?? 'var(--muted)';
function mainTag(items) {
  const order = [...S.data.tags].sort((a, b) => !a.color - !b.color);   // one with a colour first
  const all = order.find(t => items.every(i => i.tags?.includes(t.label)));
  const count = t => items.filter(i => i.tags?.includes(t.label)).length;
  const best = all ?? order.filter(count).sort((a, b) => count(b) - count(a))[0];
  return best;
}

// the loaded weeks (set by the Schedule view): a step outside them is not on screen but the chain goes on there
let range = { from: '', to: '9999' };
// a chain's points on screen, from top to bottom: its visible steps; a gap where a filter hides a step (the line breaks
// off there and picks up again, so a hidden step still shows); and the list's top or bottom edge where the chain
// goes on beyond the loaded weeks
function points(c, sc) {
  const top = sc.getBoundingClientRect().top + sc.clientTop - sc.scrollTop;
  const box = r => { const b = r.getBoundingClientRect(); return { top: b.top - top, bottom: b.bottom - top }; };
  const rows = [...sc.querySelectorAll('tbody > tr.row[data-id]')], body = box(sc.querySelector('table.agenda tbody'));
  const pts = [];
  for (const [n, i] of c.items.entries()) {
    const row = rows.find(r => r.dataset.id === String(i.id) && (i.at_date ? r.dataset.date === i.at_date : r.matches('.step'))) ?? rows.find(r => r.dataset.id === String(i.id));
    if (row) { const b = box(row); pts.push({ y: (b.top + b.bottom) / 2, item: i, n, date: i.at_date ?? row.dataset.date, kind: 'step' }); continue; }
    const day = i.closed_day ?? i.at_date;
    if (!day || !rows.length) continue;   // an undated step that is not listed has no place of its own
    if (day < range.from) { pts.push({ y: body.top, item: i, n, date: range.from, kind: 'edge' }); continue; }
    if (day > range.to) { pts.push({ y: body.bottom, item: i, n, date: range.to, kind: 'edge' }); continue; }
    // hidden by a filter: in the space between the rows its date falls between
    const k = rows.findIndex(r => r.dataset.date > day);
    const above = k < 0 ? rows.at(-1) : rows[k - 1], below = k < 0 ? null : rows[k];
    // before the first row or after the last one: just outside it, a short stub away (not at the list's edge)
    const y0 = above ? box(above).bottom : box(below).top - 2 * STUB, y1 = below ? box(below).top : box(above).bottom + 2 * STUB;
    pts.push({ y: (y0 + y1) / 2, item: i, n, date: day, kind: 'gap' });
  }
  pts.sort((a, b) => a.y - b.y);   // the step that needs a date is listed above this week, even if the one before it is in it
  // the edges: only the last point above the list and the first below it; hidden steps side by side make one gap
  const up = pts.filter(p => p.kind === 'edge' && p.date === range.from).at(-1), down = pts.find(p => p.kind === 'edge' && p.date === range.to);
  return pts.filter((p, k) => p.kind === 'step' || p === up || p === down
    || (p.kind === 'gap' && !(pts[k - 1]?.kind === 'gap' && Math.abs(pts[k - 1].y - p.y) < 1)));
}

const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };

export function drawChains(loaded) {
  if (loaded) range = loaded;
  const sc = document.querySelector('#view .list-scroll'), table = sc?.querySelector('table.agenda');
  sc?.querySelector('svg.chains')?.remove();
  if (!table) return;
  const on = isDesktop();
  const list = on ? chains().map(c => ({ ...c, pts: points(c, sc) })).filter(c => c.pts.some(p => p.kind === 'step') && c.pts.length > 1) : [];   // a lone step with nothing to link to is no chain
  for (const c of list) { c.from = c.pts[0].y; c.to = c.pts.at(-1).y; }
  const lanes = assignLanes(list);
  // the lane column takes width from What, so rows may rewrap: keep the row at the top where it was
  const top = sc.getBoundingClientRect().top, anchor = [...sc.querySelectorAll('tr')].find(r => r.getBoundingClientRect().bottom > top);
  const before = anchor?.getBoundingClientRect().top;
  setColWidth('agenda', 'lane', lanes ? PAD * 2 + LANE * (lanes - 1) : 0);
  if (anchor) sc.scrollTop += anchor.getBoundingClientRect().top - before;
  if (!lanes) return;
  const col = sc.querySelector('tr.row > td.c-lane');
  if (!col) return;
  // positions are read from the layout as it is now (after the lane column settled, rows may have rewrapped)
  for (const c of list) c.pts = points(c, sc);
  const x0 = col.getBoundingClientRect().right - sc.getBoundingClientRect().left - sc.clientLeft + sc.scrollLeft - PAD;
  const svg = el('svg', { class: 'chains', width: sc.scrollWidth, height: sc.scrollHeight, 'aria-hidden': 'true' });
  for (const c of list) {
    const g = el('g', { 'data-chain': c.items.map(i => i.id).join(' '), 'data-chain-id': c.id, style: `color:${c.color}` });
    const x = x0 - c.lane * LANE, name = el('title', {}); name.textContent = chainLabel(c.id).name; g.append(name);
    c.pts.forEach((b, k) => {
      const a = c.pts[k - 1]; if (!a) return;
      const trim = p => p.kind === 'step' ? radius(p) : p.kind === 'gap' ? GAP : 0;   // stop short of a ring, or break at a hidden step
      const ya = a.y + trim(a), yb = b.y - trim(b);
      if (yb <= ya) return;
      g.append(el('line', { x1: x, x2: x, y1: ya, y2: yb, class: Math.max(a.n, b.n) <= c.lastDone ? 'done' : 'ahead' }));
      g.append(el('line', { x1: x, x2: x, y1: ya - R, y2: yb + R, class: 'hit' }));
      // a short crossbar where the line breaks off for a hidden step, on both sides of the break
      if (a.kind === 'gap') g.append(el('line', { x1: x - CAP, x2: x + CAP, y1: ya, y2: ya, class: 'cap' }));
      if (b.kind === 'gap') g.append(el('line', { x1: x - CAP, x2: x + CAP, y1: yb, y2: yb, class: 'cap' }));   // a wide invisible band you can point at
    });
    for (const p of c.pts.filter(p => p.kind === 'step')) {
      g.append(el('circle', { cx: x, cy: p.y, r: radius(p), class: closed(p.item) ? 'closed' : 'open' }));
      g.append(el('circle', { cx: x, cy: p.y, r: R + 4, class: 'hit', 'data-step': p.item.id }));   // click a step: open it
    }
    svg.append(g);
  }
  sc.append(svg);
  focusChain();
}

// Which chain is forward: with a row selected, its chain (if it has none, every chain is dimmed); the others stay
// dimmed and can't be pointed at. With nothing selected, the one you point at, by its line or by a row of it. The lane strip itself is the chains' ground: a row
// doesn't react to the pointer or to clicks there, so it never fights a line you are aiming for.
let hovered = null;
const chainOf = (svg, id) => id && [...svg.children].find(x => x.dataset.chain.split(' ').includes(String(id)));
function focusChain() {
  const svg = document.querySelector('#view svg.chains'); if (!svg) return;
  const sel = document.querySelector('#view tr.row.selected'), picked = sel && chainOf(svg, sel.dataset.id);
  const g = sel ? picked : chainOf(svg, hovered) ?? [...svg.children].find(x => Number(x.dataset.chainId) === S.f.chain);   // a row outside every chain selected: all dimmed, none answers; the chain filtered to stays forward
  svg.classList.toggle('locked', !!sel);
  for (const x of svg.children) x.classList.toggle('on', x === g);
}
document.addEventListener('mouseover', e => {
  const line = e.target.closest?.('svg.chains g'), lane = e.target.closest?.('#view table.agenda td.c-lane');
  const r = !lane && e.target.closest?.('#view table.agenda tr.row');
  const id = line ? line.dataset.chain.split(' ')[0] : r ? r.dataset.id : null;
  if (id !== hovered) { hovered = id; focusChain(); }
});
for (const type of ['pointerdown', 'click'])   // a press on the bare lane strip is not a press on the row
  document.addEventListener(type, e => { if (e.target.closest?.('#view table.agenda td.c-lane')) e.stopPropagation(); }, true);
document.addEventListener('click', e => {
  const step = e.target.closest?.('svg.chains circle.hit');
  if (step) return document.querySelector(`#view tr.row[data-id="${step.dataset.step}"]`)?.click();
  const line = e.target.closest?.('svg.chains line.hit'); if (!line) return;   // a chain's line: show only that chain (again: all)
  const id = Number(line.closest('g').dataset.chainId);
  filterChain(S.f.chain === id ? null : id);
});
document.addEventListener('click', () => setTimeout(focusChain));   // after the selection changed
// the columns changed (divider dragged, window or pane resized): draw again from the new layout
let raf = 0;
document.addEventListener('columns', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { if (document.querySelector('#view table.agenda')) drawChains(); }); });
