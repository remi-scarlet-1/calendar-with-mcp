// Schedule: scheduled items grouped by week. What needs you now stands above the rest of this week: "Today", "Overdue"
// (open, though its day has passed), "Follow up" (the day to chase someone has come) and "Needs a date" (a chain's undated
// step whose turn it is).
// The undated steps still to come are slim rows below the step they follow; one closed after its turn came stays a full row.
// What was finished before its day, or had none, stands on the day it was closed (closed_day), with its planned day below.
import { h, addDays, days, monday, everyShort, isDesktop, phoneMedia } from '../util.js';
import { S, CLOSED, api, load, short, render, refilter, toast, fail } from '../core.js';
import { tagOk, textOk, wordsOk, kindOk, stateOk, chainOk, nFilters, noMatch, searchAllRow } from '../filters.js';
import { drawChains, chainSteps, chainLabel } from '../chains.js';
import { kindIcon, whatCell, tags, statusPill, rowState, listTable, weekLabel, listScroller, offsetIn, glideTo, sortable, regroup, grip, shownState, menu, closeMenus, stIcon, ST_LABEL } from '../ui.js';
import { stepsBelow, thenNext } from '../steps.js';
import { CAL } from '../datefield.js';
import { pane } from '../pane.js';

// countdown colour by days only, never by state
const urgency = d => (d < 0 ? 'past' : d <= 3 ? 'red' : d <= 14 ? 'amber' : 'far');

// The whole timeline, past and future. Each date of a repeating item acts like a one-off item with its own state:
// a date you marked or moved stays, a past date left open shows as missed, and of the open dates ahead only the next one,
// but of an event (it takes your time) all of the next four weeks, unless it is on most days.
const AHEAD = 28;
function visible(items, t) {
  const seenRepeat = new Set();
  return items.filter(i => {
    const it = S.itemMap[i.id];
    if (!it?.unit || i.occurrence || i.date < t) return true;
    if (seenRepeat.has(i.id)) return !!i.moved_from || (it.kind === 'event' && !(it.unit === 'weekday' || (it.unit === 'day' && it.every < 7)) && days(i.date, t) <= AHEAD);
    seenRepeat.add(i.id); return true;
  });
}
// handed over in time: your own aim, or an answer, that waits on someone now has its next day when you chase them
const handedOver = (i, t) => {
  const it = S.itemMap[i.id];
  // an answer that may come any day of a range, from someone you wait on: nothing to do today, so it stands at the range's end
  if (it?.wait_id && it.kind === 'result' && it.certainty === 'window' && !it.unit && it.state === 'open' && it.wait_follow_up_on > t && i.date <= t && i.end_date > t) return { ...i, date: i.end_date, from: i.date };
  return it?.wait_id && it.at_date && !it.unit && it.state === 'open' && ['aim', 'result'].includes(it.kind) && (i.end_date ?? i.date) < t
    ? { ...i, date: it.wait_follow_up_on, time: null, end_date: null, end_time: null, missed: false, chase: true, own: i.end_date ?? i.date } : i;
};
// what is late: 'due' (still open after its last day; of a series the newest such date stands for all) or 'chase' (a follow-up that is due)
function overdue(items, t) {
  const out = new Map(), newest = new Map();
  for (const i of items) {
    const it = S.itemMap[i.id]; if (!it || it.needs_date) continue;
    const open = it.unit ? !i.occurrence : it.state === 'open', over = open && ((i.end_date ?? i.date) < t || overAlready(i, t));
    if (i.chase) { if (it.wait_follow_up_on <= t) out.set(i, 'chase'); }
    else if (it.unit) { if (over) newest.set(i.id, i); }
    else if (over && it.at_date) out.set(i, 'due');
    else if (open && it.wait_id && it.wait_follow_up_on <= t) out.set(i, 'chase');
  }
  for (const i of newest.values()) out.set(i, 'due');
  return out;
}

// the source states the time in another zone: a small globe; hover (or the details pane) shows that time
const GLOBE = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="6.3"/><path d="M1.7 8h12.6M8 1.7c-2.2 2.4-2.2 10.2 0 12.6M8 1.7c2.2 2.4 2.2 10.2 0 12.6"/></svg>';
const zoneBadge = (time, orig) => orig ? ` <span class="zone tip" data-tip="${h(orig)}" aria-label="${h(orig)}">${GLOBE}</span>` : '';
// what a step that has come up belongs to: its chain's own name, and the step before it
function cameUp(it) {
  const steps = chainSteps(it.chain_id), before = steps[steps.findIndex(s => s.id === it.id) - 1], own = chainLabel(it.chain_id).own;
  return own || before ? `<div class="sub after">${[own && h(own), before && `after ${h(before.title)}`].filter(Boolean).join(' · ')}</div>` : '';
}
// the last date of a series that ends: nothing comes after it
const lastOne = (i, it) => {
  if (!it.until_date || !i.series_date) return false;
  const on = i.series_date, [y, m, d] = on.split('-').map(Number), months = { month: 1, year: 12 }[it.unit];
  const next = months ? new Date(Date.UTC(y, m - 1 + months * it.every, Math.min(d, 28))).toISOString().slice(0, 10) : addDays(on, it.unit === 'weekday' ? (new Date(on + 'T00:00:00Z').getUTCDay() === 5 ? 3 : 1) : it.every * (it.unit === 'week' ? 7 : 1));
  return next > it.until_date;
};
const oneOf = (a, b) => `${a.slice(0, 7) === b.slice(0, 7) ? Number(a.slice(8)) : short(a)}–${short(b)}`;   // 4–8 Jan
// a shift over midnight that ended this morning is over, though its last day is today
const timeNow = () => new Date().toLocaleTimeString('en-GB', { timeZone: S.data.home_tz, hour: '2-digit', minute: '2-digit' });
const overAlready = (i, t) => i.end_date === t && !!i.end_time && i.end_time < i.time && i.end_date === addDays(i.date, 1) && i.end_time <= timeNow();
// more: how many earlier dates of the series are open too
function row(i, t, now, more = 0) {
  const it = S.itemMap[i.id] ?? i, over = overAlready(i, t), oneNight = i.end_time && i.end_time < i.time && i.end_date === addDays(i.date, 1), d = days((i.end_date ?? i.date) < t && !oneNight ? i.end_date ?? i.date : i.date, t);   // what is over counts from its last day
  const repeat = it.unit ? `<span class="rep" title="repeats every ${it.every > 1 ? `${it.every} ${it.unit}s` : it.unit}${it.until_date ? `, until ${short(it.until_date, true)}` : ''}">↻ ${lastOne(i, it) ? 'last' : everyShort(it)}</span>` : '';
  const night = i.end_time && i.end_date === addDays(i.date, 1) && i.end_time < i.time;   // over midnight
  // times in home time; the source's own time zone as a hint
  const time = i.closed_at ? '' : it.certainty === 'window' ? `one day, ${oneOf(i.from ?? i.date, i.end_date ?? it.end_date)}${i.time ? ` · ${i.time}` : ''}`
    : [i.time, i.end_time].filter(Boolean).join('–') + (night ? (i.end_time > '00:00' ? '<sup title="the next day">+1</sup>' : '') : i.end_date ? `${i.time ? ' ' : ''}until ${short(i.end_date)}` : '');
  const undated = !it.at_date || i.chase, closed = CLOSED.includes(rowState(i));
  // under way: which day of it is today, or how much of the range is left
  const last = i.end_date, span = night && !closed && last === t ? (over ? null : 'now') : !closed && last && i.date < t && last >= t ? (it.certainty === 'window' ? `${days(last, t)} d left` : `day ${1 - d}/${days(last, i.date) + 1}`) : null;
  return {
    cls: [((i.date < t && (i.end_date ?? i.date) < t && !now) || closed) && 'past', now && 'due', it.draft && 'draft', undated && it.wait_id && 'chase'].filter(Boolean).join(' '),
    attrs: ` data-id="${h(i.id)}" data-date="${it.needs_date || undated ? '' : h(i.date)}"${i.series_date ? ` data-on="${h(i.series_date)}"` : ''}`,
    cells: `<td class="c-kind">${kindIcon(i.kind)}</td>
    <td class="c-date">${it.needs_date ? `<button class="btn btn-sm" data-step="${i.id}" title="Give it a date, or say who you are waiting on">Set date…</button>`
      : `<b class="sel-text">${short(i.date, true)}</b><div class="sub when">${undated ? closed ? ST_LABEL[it.state].toLowerCase() : `follow up${i.own ? ` <span class="moved">was ${short(i.own)}</span>` : ''}` : time + zoneBadge(time, i.original_time)}${i.moved_from ? `${time ? ' ' : ''}<span class="moved">was ${i.moved_from === i.date && it.local?.time ? it.local.time : short(i.moved_from)}</span>` : ''}</div>${more ? `<div class="sub more-late">+${more} earlier</div>` : ''}`}</td>
    <td class="c-in"><div class="inwrap">${it.needs_date ? '<span class="in amber">now</span>' : `<span class="in ${closed ? 'past' : now && d <= 0 ? 'red' : span ? 'amber' : urgency(d)}"${i.moved_from ? ` title="Moved from ${short(i.moved_from, true)}"` : ''}>${span ?? (d === 0 ? 'today' : d > 0 ? `${d} d` : `${-d} d ago`)}</span>`}${repeat}</div></td>
    <td class="what">${whatCell(it)}${it.at_date || it.chain_id == null ? '' : cameUp(it)}</td>
    <td class="c-lane"></td>
    <td class="c-tags">${tags(i.tags)}</td>
    <td class="c-status">${statusPill(i.id, rowState(i), it.unit ? i.series_date : null)}</td>`,
  };
}

// an undated step still to come (or already closed), below the row of item `host`
const stepRow = (s, host, drag) => ({
  cls: ['step', CLOSED.includes(s.state) && 'past', s.draft && 'draft', drag && 'sortable'].filter(Boolean).join(' '),
  attrs: ` data-id="${s.id}" data-host="${host}"`,
  cells: `<td class="c-gap">${drag ? grip() : ''}</td>
    <td class="c-step" colspan="3"><div class="step-in">${kindIcon(s.kind, true)}<div class="what">${whatCell(s)}</div></div></td>
    <td class="c-lane"></td>
    <td class="c-tags">${tags(s.tags)}</td>
    <td class="c-status">${statusPill(s.id, shownState(s))}</td>`,
});
// dropped somewhere else in its little list: it now follows the row above it (the first one follows the dated step itself)
sortable('table.agenda tr.step.sortable', (rows, row) => {
  const above = rows[rows.indexOf(row) - 1];
  return api('/api/chains', { item_id: Number(row.dataset.id), after_id: Number(above ? above.dataset.id : row.dataset.host) }).then(() => { setTimeout(() => pane.catchUp()); });
}, regroup);

// The list reaches back S.pastWeeks whole weeks and a year ahead. Scrolling to within a screen of the top loads
// PAST_STEP more weeks above, keeping what you see in place, for as long as anything older exists. A load always
// reaches at least the next older entry, so a long empty stretch (or a date far in the past) takes one step, not
// a load per eight empty weeks.
const PAST_STEP = 8;
const fromDay = () => addDays(monday(S.data.today), -7 * S.pastWeeks);
// the newest date older than what is loaded (null: nothing older)
const nextOlder = () => { const f = fromDay(); return S.data.items.reduce((m, i) => { const d = i.closed_day ?? i.at_date; return d && d < f && !(m >= d) ? d : m; }, null); };
const hasMore = () => nextOlder() != null;
const scroller = listScroller, offset = offsetIn;
// the starting point: this week's label (or the next week that has something) as the top line
const nowAnchor = () => [...document.querySelectorAll('#view tr.group[data-wk]')].find(r => r.dataset.wk >= monday(S.data.today));
const jumpToNow = (smooth = false) => {
  const sc = scroller(), g = nowAnchor();
  const top = g ? sc.scrollTop + offset(g, sc) : sc.scrollHeight;
  if (!smooth) { sc.scrollTop = top; return; }
  jumping = true; glideTo(sc, top, () => { jumping = false; });   // no loading while it glides
};

let loading = false, jumping = false;
async function loadEarlier() {
  if (loading || !hasMore()) return;
  loading = true;
  const sc = scroller(), fromBottom = sc.scrollHeight - sc.scrollTop;
  S.pastWeeks = Math.max(S.pastWeeks + PAST_STEP, -days(monday(nextOlder()), monday(S.data.today)) / 7);
  render.after = () => { const s = scroller(); s.scrollTop = s.scrollHeight - fromBottom; };   // the older weeks appear above; what you saw stays put
  try { await render(); } finally { loading = false; }
}
const onSchedule = () => S.tab === 'agenda' && !S.q && document.querySelector('#view table.agenda');
const nearTop = () => { const sc = scroller(); if (onSchedule() && !jumping && sc.scrollTop < sc.clientHeight) loadEarlier(); };
// back to the starting point: the floating "Jump to this week" pill, the Schedule tab clicked again, or T
export const recenter = () => { if (onSchedule()) jumpToNow(true); };
// the pill floats at the bottom of the list as soon as you are off the starting point; its arrow points to this week
function syncToday() {
  const b = document.querySelector('#view [data-today]'), g = nowAnchor(); if (!b) return;
  const sc = scroller(), start = g ? Math.max(0, Math.min(sc.scrollTop + offset(g, sc), sc.scrollHeight - sc.clientHeight)) : sc.scrollTop;
  b.hidden = Math.abs(sc.scrollTop - start) <= 2;
  b.querySelector('span').textContent = start < sc.scrollTop ? '↑' : '↓';
}
// Clicking a chain's line shows only that chain: reach back far enough to load its first step, and start there.
// Showing all again goes back to this week.
const toFirst = () => { const sc = scroller(), g = document.querySelector('#view tr.group'); if (g) sc.scrollTop += offset(g, sc); };
document.addEventListener('chainfilter', e => {
  const id = e.detail ?? null;
  S.f.chain = id;
  if (id != null) {
    const first = chainSteps(id).find(s => s.at_date)?.at_date;
    if (first && first < fromDay()) S.pastWeeks = Math.max(S.pastWeeks, Math.ceil(-days(monday(first), monday(S.data.today)) / 7));
  }
  refilter(id != null ? 'first' : 'now');
});

// a short list (a filter leaves a few rows) still scrolls far enough that the first week, or this week, can be the
// top line: a spacer under the list makes up the missing height, so "Nothing earlier" tucks away as it does unfiltered
// (measured again whenever the list's or the window's height changes: a spacer that is too small would leave it half in view)
const refit = new ResizeObserver(() => { if (onSchedule()) { fillShort(); springBack(); } });
function watchHeight() {
  refit.disconnect();
  for (const e of document.querySelectorAll('#view > .list-scroll, #view > .list-scroll > table')) refit.observe(e);
}
function fillShort() {
  const sc = scroller(); if (sc === document.scrollingElement) return;
  let fill = sc.querySelector(':scope > .list-fill');
  if (!fill) { fill = document.createElement('div'); fill.className = 'list-fill'; fill.setAttribute('aria-hidden', 'true'); sc.append(fill); }
  // the list's own height, without the spacer (scrollHeight would not tell: it never drops below the view)
  const natural = fill.offsetTop + parseFloat(getComputedStyle(sc).paddingBottom);
  const firsts = document.querySelector('#view tr.row') ? [document.querySelector('#view tr.group'), nowAnchor()].filter(Boolean) : [];   // nothing listed: nothing to fill
  const need = firsts.length ? Math.max(...firsts.map(g => sc.scrollTop + offset(g, sc))) + sc.clientHeight - natural : 0;
  fill.style.height = Math.max(0, Math.ceil(need)) + 'px';
}
// "Nothing earlier" shows only while you pull past the earliest week: shortly after you stop, the list springs
// back so that week's label is the top line again (on a desktop, where the list scrolls on its own)
let spring = 0;
function springBack() {
  clearTimeout(spring);
  const sc = scroller(), first = document.querySelector('#view tr.group');
  if (sc === document.scrollingElement || !first || !document.querySelector('#view .list-lead.end')) return;
  const rest = Math.min(sc.scrollTop + offset(first, sc), sc.scrollHeight - sc.clientHeight);
  if (sc.scrollTop >= rest - 1) return;
  spring = setTimeout(() => glideTo(sc, rest, springBack), 600);   // cut short (another scroll): looks again
}
document.addEventListener('scroll', () => { if (onSchedule()) { nearTop(); syncToday(); springBack(); } }, { capture: true, passive: true });
document.addEventListener('click', e => { if (e.target.closest('[data-today]')) recenter(); });

// "All…" beside Overdue: every row listed there done, dropped or moved to today in one go (one Undo)
// a long chain shows its next steps; the rest on a click
const FOLD = 5, unfolded = new Set();
document.addEventListener('click', e => { const b = e.target.closest('[data-unfold]'); if (b) { unfolded.add(Number(b.dataset.unfold)); render(); } });
let lateRows = [];
document.addEventListener('click', e => {
  const b = e.target.closest('[data-lateall]'); if (!b) return;
  // what waits on someone or is still an agent's draft is looked at on its own
  const rows = lateRows.filter(i => !S.itemMap[i.id].wait_id && !S.itemMap[i.id].draft), left = lateRows.length - rows.length, back = rows.reduce((n, i) => n + Math.max(0, (S.missed.get(i.id)?.length ?? 1) - 1), 0), plus = back ? ` and ${back} earlier date${back > 1 ? 's' : ''}` : '';
  const m = menu(b, { key: 'lateall', cls: 'status', html: `<div class="menu-h">All ${rows.length} overdue${plus}${left ? `<br>without the ${left} waiting or draft` : ''}</div>${['done', 'dropped'].map(o => `<button class="st-${o}" data-late="${o}">${stIcon(o)}<span>${ST_LABEL[o]}</span></button>`).join('')}<button data-late="today">${CAL}<span>Move to today</span></button>` });
  m?.addEventListener('click', async ev => {
    const how = ev.target.closest('[data-late]')?.dataset.late; if (!how) return;
    closeMenus();
    try {
      await thenNext(async () => {
        for (const i of rows) {
          const it = S.itemMap[i.id], series = !!i.series_date;
          if (how !== 'today') await (series ? api('/api/occurrences', { item_id: i.id, on_date: (S.missed.get(i.id) ?? [i]).map(x => x.series_date), state: how }) : api(`/api/items/${i.id}`, { state: how }, 'PATCH'));
          else if (series) await api('/api/occurrences', { item_id: i.id, on_date: i.series_date, date: addDays(i.moved_from ? S.data.occurrences.find(o => o.item_id === i.id && o.on_date === i.series_date).moved_date : i.series_date, days(S.data.today, i.date)) });
          else { const by = days(S.data.today, i.date); await api(`/api/items/${i.id}`, { schedule: { at_date: addDays(it.at_date, by), ...(it.certainty === 'window' ? { end_date: addDays(it.end_date, by) } : {}) } }, 'PATCH'); }
        }
      });
      const more = how === 'today' ? back : 0;
      toast(`${rows.length} overdue${how === 'today' ? '' : plus}: ${how === 'today' ? 'moved to today' : ST_LABEL[how].toLowerCase()}${more ? `; ${more} earlier date${more > 1 ? 's' : ''} of a series still open` : ''}`); pane.catchUp();
    } catch (err) { await load(); fail(err); }
  });
});

// where a row stands: by day and time; what was finished early behind the rest of that day, in the order it was finished
const spot = i => i.date + (i.closed_at ? `~${i.closed_at}` : i.time ?? '');
export async function agenda() {
  const t = S.data.today, mon = monday(t);
  const from = fromDay();
  const to = S.data.items.reduce((m, i) => (i.day > m ? i.day : m), addDays(t, 365));   // a year, or as far as anything is dated
  const { items } = await api(`/api/agenda?from=${from}&to=${to}`);
  // after drawing: just opened (from another tab, or the page loaded) = start at this week; else keep the place
  // (at today it stays at today, though rows moved above it)
  const pill = document.querySelector('#view [data-today]'), atNow = !!pill?.hidden && !render.after;
  const opened = render.tab !== 'agenda', keep = render.after;
  const go = render.go; render.go = null;   // 'first' (the first week listed) or 'now' (today)
  render.after = () => { drawChains({ from, to }); fillShort(); watchHeight(); if (go === 'first') toFirst(); else if (opened || atNow || go === 'now') jumpToNow(); else keep?.(); syncToday(); nearTop(); springBack(); };
  const below = stepsBelow(), listed = visible(items, t).map(i => handedOver(!i.missed && i.kind !== 'result' && (S.itemMap[i.id]?.unit ? !i.occurrence || i.occurrence === 'open' : S.itemMap[i.id]?.state === 'open') && overAlready(i, t) ? { ...i, missed: true } : i, t)).sort((a, b) => spot(a).localeCompare(spot(b))), last = new Map(listed.map((i, k) => [i.id, k])), late = overdue(listed, t);   // a series shows its steps once, below its last row
  S.missed = new Map();                                             // a series' open past dates, for its state menu
  for (const i of listed) if (i.missed && i.series_date) S.missed.set(i.id, [...S.missed.get(i.id) ?? [], i]);
  const ok = (i, state) => tagOk(i) && chainOk(i) && (textOk(i) || (S.itemMap[i.id]?.needs_date && wordsOk(cameUp(S.itemMap[i.id]).replace(/<[^>]+>/g, ' ')))) && kindOk(i.kind) && (stateOk(state) || (i.missed && stateOk('missed')));
  lateRows = [];
  const drag = !nFilters() && !phoneMedia.matches;   // reorder only a full list, never a filtered part of it; on a phone in the details only, not by accident while scrolling
  const groups = [], [now, due, chase, ask] = ['Today', 'Overdue', 'Follow up', 'Needs a date'].map(label => ({ wk: mon, label, rows: [] }));
  let rows = 0;
  listed.forEach((i, k) => {
    // a row stays listed for a step below it that the filters let through
    const all = last.get(i.id) === k ? below.get(i.id) ?? [] : [], steps = all.filter(s => ok(s, shownState(s)));
    if (!ok(i, rowState(i)) && !steps.length) return;
    const open = !CLOSED.includes(rowState(i)), before = monday(i.date) === mon && (i.date < t || (i.date === t && !open)),   // finished today: above, out of the way of what is still open
      wk = before ? addDays(mon, -1) : monday(i.date);
    let into = S.itemMap[i.id]?.needs_date ? ask : late.get(i) === 'due' ? due : late.has(i) ? (S.itemMap[i.id].wait_follow_up_on === t || (!i.chase && S.itemMap[i.id].at_date && i.date === t) ? now : chase) : open && (i.date === t || (i.date < t && i.end_date >= t)) ? now : null;
    if (!into) {
      if (groups.at(-1)?.wk !== wk) groups.push({ wk, label: before ? 'Earlier this week' : weekLabel(wk, mon), rows: [] });
      into = groups.at(-1);
    }
    const r = row(i, t, late.has(i) || into === due, into === due ? (S.missed.get(i.id)?.length ?? 1) - 1 : 0);
    if (!ok(i, rowState(i))) r.cls += ' context';                       // here only for its step below
    into.n = (into.n ?? 0) + 1; if (into === due) lateRows.push(i);
    // a window's own steps stay with it (range: listed after what is fixed)
    const range = into === now && S.itemMap[i.id]?.certainty === 'window' && i.date !== i.end_date, slim = steps.map(s => stepRow(s, i.id, drag && all.length > 1));
    if (slim.length > FOLD && !unfolded.has(i.id)) slim.splice(FOLD - 1, Infinity, { cls: 'step fold-more', attrs: '', cells: `<td class="c-gap"></td><td class="c-step" colspan="3"><button type="button" class="btn-link" data-unfold="${i.id}">${slim.length - FOLD + 1} more steps</button></td><td class="c-lane"></td><td class="c-tags"></td><td class="c-status"></td>` });
    into.rows.push(...[r, ...slim].map(x => ({ ...x, range })));
    rows++;
  });
  // above the rest of this week, below what is past
  now.rows = now.rows.map((r, k) => [r, k]).sort((a, b) => !!a[0].range - !!b[0].range || a[1] - b[1]).map(x => x[0]);   // what is fixed for today before what may be any day
  if (!now.rows.length && rows && !nFilters()) { now.keep = true; now.label = 'Today <span class="sub">nothing due</span>'; }
  for (const g of [due, chase, ask]) if (g.n > 1) g.label += ` <span class="n">${g.n}</span>`;
  if (due.n > 1 && lateRows.some(i => !S.itemMap[i.id].wait_id && !S.itemMap[i.id].draft)) due.label += ' <button class="btn-link" data-menu data-lateall title="All of them at once">All…</button>';
  const k = groups.findIndex(g => g.wk >= mon);
  groups.splice(k < 0 ? groups.length : k, 0, ...[now, chase, due, ask].filter(g => g.rows.length || g.keep));
  return listTable({
    cols: 'agenda', cls: 'agenda', groups, labelled: true, empty: noMatch(`Nothing here yet. New item${isDesktop() ? ' (N)' : ''} adds a date, and the steps after it if you like. An agent can fill it too: Settings has its access.`), foot: searchAllRow(),
    lead: hasMore() ? '<div class="list-lead">Loading earlier weeks…</div>' : rows ? '<div class="list-lead end">Nothing earlier</div>' : '',
    head: '<th colspan="2">Date</th><th class="c-in"><span>In</span></th><th>What</th><th class="c-lane" data-grip></th><th class="c-tags">Tags</th><th class="c-status">Status</th>',
  }) + '<button class="btn float-pill" data-today hidden title="Back to today (T)"><span>↑</span> Jump to today</button>';
}
