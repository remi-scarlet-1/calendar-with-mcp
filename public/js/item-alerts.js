// The Alerts row of a scheduled item: one line for each alert, changed in place, with the day and time it comes to at its end.
// Nothing of its own: the line is the one from Settings (a reminder before items with a time).
// The hidden field holds what is saved: "null" (what Settings says) or the list of minutes before the start ([] = none).
// An all-day item starts at midnight; its alerts are days before plus a time of day (900 = 09:00 the day before, -540 = 09:00 that day).
import { h, I, addDays, inZone } from './util.js';
import { S, short } from './core.js';

const DAY = 1440, WEEK = 7 * DAY, MAX = 6, LONGEST = 4 * WEEK;       // as on the server (src/writes.js)
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const minutes = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
const span = m => (m > DAY && m % DAY ? `${plural(Math.floor(m / DAY), 'day')} ${span(m % DAY)}` : m % (7 * DAY) === 0 ? plural(m / 7 / DAY, 'week') : m % DAY === 0 ? plural(m / DAY, 'day') : m % 60 === 0 ? `${m / 60} h` : m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
const daysBefore = d => (d === 0 ? 'on the day' : `${span(d * DAY)} before`);
// an all-day alert as its two parts: how many days before, and the time of day (in minutes)
const parts = m => { const d = Math.ceil(m / DAY) || 0; return { d, at: d * DAY - m }; };

export const alertWords = (m, timed = true) => {
  if (!timed) { const { d, at } = parts(m); return `${daysBefore(d)}, ${hhmm(at)}`; }
  return m === 0 ? 'at the start' : m < 0 ? `${span(-m)} after the start` : `${span(m)} before`;
};
export const alertPicker = list => `<input type="hidden" name="alerts" value="${h(JSON.stringify(list))}"><div class="alert-lines"></div><div class="alert-foot"></div>`;

// A line is { u, n, at }: n minutes or hours before the start, or n days or weeks before (or on the day itself) at a time of day.
const UNITS = { start: ['At the start'], min: ['minute before', 'minutes before'], h: ['hour before', 'hours before'], same: ['On the day'], day: ['day before', 'days before'], week: ['week before', 'weeks before'] };
const COUNTED = ['min', 'h', 'day', 'week'], CLOCK = ['same', 'day', 'week'], UNTIMED = CLOCK;
const FACTOR = { min: 1, h: 60, day: DAY, week: WEEK };
// start: when the item starts, in minutes after midnight here; null without a time
const toMinutes = (l, start) => (l.u === 'start' ? 0 : (COUNTED.includes(l.u) ? l.n * FACTOR[l.u] : 0) + (CLOCK.includes(l.u) ? (start ?? 0) - l.at : 0));
function toLine(m, start) {
  const wall = (start ?? 0) - m, days = -Math.floor(wall / DAY), at = wall + days * DAY;
  if (start != null && m === 0) return { u: 'start', n: 1, at };
  if (start != null && m > 0 && (m <= 180 || (!days && m % 60 === 0))) return m % 60 ? { u: 'min', n: m, at } : { u: 'h', n: m / 60, at };
  return days === 0 ? { u: 'same', n: 1, at } : days % 7 ? { u: 'day', n: days, at } : { u: 'week', n: days / 7, at };
}

const pen = document.createElement('canvas').getContext('2d');

// on: the date of the series that is open (of any other item, the date typed in the form counts)
export function wireAlerts(form, on = null) {
  const field = form.querySelector('[name=alerts]'), box = form.querySelector('.alert-lines'), foot = form.querySelector('.alert-foot');
  const val = name => form.querySelector(`[name=${name}]`)?.value ?? '', startAs = val('at_date');
  const { lead_min: lead, devices } = S.data.alerts;
  const here = (date, time) => { const tz = val('tz'); return (date && time && tz !== S.data.home_tz ? inZone(date, time, tz, S.data.home_tz) : null) ?? { date, time }; };   // (null: the zone is still being typed)
  const startNow = () => { const t = val('at_time'); return t ? minutes(here(val('at_date'), t).time) : null; };
  const usual = () => (start != null && lead != null ? [lead] : []);
  const linesOf = list => [...list].sort((a, b) => b - a).map(m => toLine(m, start));

  let start = startNow(), saved = JSON.parse(field.value), own = saved !== null, lines = linesOf(saved ?? usual());

  const wrong = l => {
    if (COUNTED.includes(l.u) && !(Number.isInteger(l.n) && l.n >= 1)) return 'How many?';
    if (CLOCK.includes(l.u) && l.at == null) return 'What time?';
    return toMinutes(l, start) > LONGEST ? '4 weeks at most' : '';
  };
  function save() {
    const list = [...new Set(lines.filter(l => !wrong(l)).map(l => toMinutes(l, start)))].sort((a, b) => a - b);
    field.value = JSON.stringify(own && String(list) !== String(usual()) ? list : null);   // the same as Settings says: follow Settings
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function draw() {
    box.innerHTML = lines.map((l, k) => `<div class="alert-line" data-k="${k}">
      ${COUNTED.includes(l.u) ? `<input type="number" min="1" max="999" inputmode="numeric" aria-label="How many" value="${l.n ?? ''}">` : ''}
      <select aria-label="When">${Object.keys(UNITS).filter(u => start != null || UNTIMED.includes(u)).map(u => `<option value="${u}" ${u === l.u ? 'selected' : ''}></option>`).join('')}</select>
      ${CLOCK.includes(l.u) ? `<span class="at">at <input type="time" aria-label="Time of this alert" value="${l.at == null ? '' : hhmm(l.at)}"></span>` : ''}
      <span class="comes"></span><button type="button" class="btn btn-ghost alert-del" data-alertdel aria-label="Remove this alert" title="Remove this alert">${I.x}</button></div>`).join('');
    const notes = [on && lines.length ? 'For every date of the series' : '', lines.length && !devices ? 'No device gets alerts yet: turn them on in Settings' : ''].filter(Boolean);
    foot.innerHTML = `${lines.length < MAX ? '<button type="button" class="btn-link" data-alertadd>+ Add alert</button>' : ''}${notes.map(n => `<span class="sub">${n}</span>`).join('')}`;
    words();
  }
  // the words that follow from what is typed; the fields themselves stay as they are, so typing is never interrupted
  function words() {
    const typed = val('at_date'), occ = on && typed === startAs, date = occ ? val('occ_date') || on : typed;
    const first = here(date, (occ && val('occ_time')) || val('at_time')), from = first.time ? minutes(first.time) : 0;
    const { date: today, time: clock } = inZone(new Date().toISOString().slice(0, 10), new Date().toISOString().slice(11, 16), 'UTC', S.data.home_tz);
    box.querySelectorAll('.alert-line').forEach((el, k) => {
      const l = lines[k], bad = wrong(l), out = el.querySelector('.comes'), m = bad ? 0 : toMinutes(l, start);
      for (const o of el.querySelectorAll('option')) { const w = UNITS[o.value]; o.textContent = l.n === 1 ? w[0] : w.at(-1); }
      const sel = el.querySelector('select'), css = getComputedStyle(sel);   // as wide as its words, not as its longest choice: it all fits on one line
      pen.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`; sel.style.width = `${Math.ceil(pen.measureText(sel.selectedOptions[0].textContent).width) + 30}px`;
      el.querySelector('input')?.setCustomValidity(bad);
      let text = bad, off = !!bad, full = '';
      if (!bad && start != null && m < 0) { text = 'After the start'; off = true; }
      else if (!bad && first.date) {
        const t = from - m, d = Math.floor(t / DAY), day = addDays(first.date, d), time = hhmm(t - d * DAY), over = day + time < today + clock;
        text = over ? 'Passed' : CLOCK.includes(l.u) ? short(day, true).replace(/^\S+ /, '<i>$&</i>') : `${short(day, true)} ${time}`; el.classList.toggle('over', over); full = `${short(day, true)} ${time}`;
      }
      if (off || !first.date) el.classList.remove('over');
      out.innerHTML = text; out.title = off && !bad ? 'An alert after the start does not come' : full; out.classList.toggle('bad', off);
    });
  }
  const change = () => { own = true; words(); save(); };

  const next = () => {
    const last = lines.at(-1), at = last && CLOCK.includes(last.u) ? last.at ?? 540 : start ?? 540, have = lines.filter(l => !wrong(l)).map(l => toMinutes(l, start));
    const ideas = [...(start != null ? [{ u: 'h', n: lead > 0 && lead % 60 === 0 ? lead / 60 : 1, at }] : []), { u: 'day', n: 1, at }, ...(start == null ? [{ u: 'same', n: 1, at }] : []), { u: 'day', n: 3, at }, { u: 'week', n: 1, at }, { u: 'day', n: 2, at }, { u: 'week', n: 2, at }, { u: 'week', n: 3, at }];
    return ideas.find(l => !have.includes(toMinutes(l, start)));
  };
  form.querySelector('.alert-row').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.alertadd !== undefined) { lines.push(next()); own = true; draw(); save(); box.lastElementChild.querySelector('input, select').focus(); }
    else if (b.dataset.alertdel !== undefined) { lines.splice(Number(b.closest('.alert-line').dataset.k), 1); own = true; draw(); save(); foot.querySelector('button')?.focus(); }
  });
  box.addEventListener('input', e => {
    e.stopPropagation();
    const k = Number(e.target.closest('.alert-line').dataset.k), l = lines[k]; delete l.was;
    if (e.target.type === 'number') l.n = e.target.value === '' ? null : Number(e.target.value);
    else if (e.target.type === 'time') l.at = e.target.value ? minutes(e.target.value) : null;
    else { l.u = e.target.value; if (l.at == null) l.at = 540; own = true; draw(); save(); box.children[k].querySelector('select').focus(); return; }
    change();
  });
  box.addEventListener('change', e => e.stopPropagation());
  // the item's own date or time changed: "2 days before at 18:00" stays that; without a time, "1 hour before" becomes its time of day
  const moved = e => {
    if (e.target === field || e.target.closest('.alert-lines')) return;
    const was = start; start = startNow();
    if (was !== start) {
      if (!own) { lines = linesOf(usual()); draw(); }
      else {
        if (start == null) lines = lines.map(l => (UNTIMED.includes(l.u) ? l : { ...toLine(toMinutes(l, was) - was, null), was: l }));
        else if (was == null) lines = lines.map(l => l.was ?? l);     // (the time was only being typed anew)
        if ((was == null) !== (start == null)) draw();
        save();
      }
    }
    words();
  };
  form.addEventListener('input', moved); form.addEventListener('change', moved);
  draw();
}
