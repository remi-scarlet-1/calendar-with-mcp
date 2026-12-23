// The Alerts row of a scheduled item: when to be reminded, as many times as you like, and below it the days and times
// that comes to. Nothing chosen here: what Settings says for every item (a reminder before items with a time).
// The hidden field holds what is saved: "null" (what Settings says) or the list of minutes before the start ([] = none).
// An all-day item starts at midnight; its alerts are days before plus a time of day (900 = 09:00 the day before, -540 = 09:00 that day).
import { $, h, I, addDays, inZone } from './util.js';
import { S, short } from './core.js';

const DAY = 1440, MAX = 6, LONGEST = 4 * 7 * DAY;                     // as on the server (src/writes.js)
const TIMED = [0, 10, 30, 60, 120, DAY, 3 * DAY, 7 * DAY], ALLDAY = [0, 1, 3, 7];
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const minutes = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
const span = m => (m % (7 * DAY) === 0 ? plural(m / 7 / DAY, 'week') : m % DAY === 0 ? plural(m / DAY, 'day') : m % 60 === 0 ? `${m / 60} h` : `${m} min`);
const daysBefore = d => (d === 0 ? 'on the day' : `${span(d * DAY)} before`);
// an all-day alert as its two parts: how many days before, and the time of day (in minutes)
const parts = m => { const d = Math.ceil(m / DAY) || 0; return { d, at: d * DAY - m }; };

export const alertWords = (m, timed = true) => {
  if (!timed) { const { d, at } = parts(m); return `${daysBefore(d)}, ${hhmm(at)}`; }
  return m === 0 ? 'at the start' : m < 0 ? `${span(-m)} after the start` : `${span(m)} before`;
};
export const alertPicker = list => `<input type="hidden" name="alerts" value="${h(JSON.stringify(list))}"><div class="alert-pick"></div><div class="alert-when"></div>`;

// on: the date of the series that is open (of any other item, the date typed in the form counts)
export function wireAlerts(form, on = null) {
  const field = form.querySelector('[name=alerts]'), box = form.querySelector('.alert-pick'), out = form.querySelector('.alert-when');
  const val = name => form.querySelector(`[name=${name}]`)?.value ?? '', startAs = val('at_date');
  const { lead_min: lead, digest_time: digest, devices } = S.data.alerts;
  let list = JSON.parse(field.value), timed = !!val('at_time'), at = 9 * 60;   // at: the time of day the all-day alerts share
  let other = false, extra = null;                                    // "Other" is open; what is typed there counts at once
  if (list?.length && !timed) at = parts(list[0]).at;

  const usual = () => (timed && lead != null ? [lead] : []);
  const all = () => [...new Set([...list ?? usual(), ...(extra == null ? [] : [extra])])].sort((a, b) => a - b);
  const tidy = l => (String(l) === String(usual()) ? null : l);       // the same as Settings says: follow Settings
  const save = () => { field.value = JSON.stringify(extra == null ? list : tidy(all())); when(); field.dispatchEvent(new Event('input', { bubbles: true })); };

  function chips() {
    const now = list ?? usual(), full = now.length >= MAX;
    const chip = (m, label) => { const is = now.includes(m); return `<button type="button" class="chip" data-alert="${m}" aria-pressed="${is}" ${full && !is ? `disabled title="At most ${MAX} alerts"` : ''}>${is ? I.check : ''}${h(label)}</button>`; };
    const opts = [...new Set([...(timed ? TIMED : ALLDAY.map(d => d * DAY - at)), ...now])].sort((a, b) => a - b);
    const label = m => { if (timed) return m > 0 ? span(m) : alertWords(m)[0].toUpperCase() + alertWords(m).slice(1); const p = parts(m), w = daysBefore(p.d); return `${w[0].toUpperCase()}${w.slice(1)}${p.at === at ? '' : `, ${hhmm(p.at)}`}`; };
    const units = timed ? '<select aria-label="Unit"><option value="1">min</option><option value="60">h</option><option value="1440" selected>days</option><option value="10080">weeks</option></select> before' : 'days before';
    box.innerHTML = opts.map((m, k) => `${timed && m > 0 && !(opts[k - 1] > 0) ? '<span class="sub">before:</span>' : ''}${chip(m, label(m))}`).join('')
      + (other ? `<span class="alert-other"><input type="number" min="0" max="999" inputmode="numeric" aria-label="How long before" placeholder="2">${units}<button type="button" class="btn btn-sm" data-alertadd>Add</button></span>`
        : full ? '' : '<button type="button" class="chip newtag" data-alertother title="Any other time before">+ Other</button>')
      + (timed || !now.length ? '' : `<span class="alert-at">at <input type="time" aria-label="Time of these alerts" value="${hhmm(at)}"></span>`);
  }

  // what it comes to: each alert with its day and time, the morning summary among them
  function when() {
    const typed = val('at_date'), base = on && typed === startAs ? val('occ_date') || on : typed, time = (base && on && val('occ_time')) || val('at_time');
    if (!base) { out.innerHTML = '<span class="sub">With a date set, the exact days and times stand here.</span>'; return; }
    const tz = val('tz'), home = time && tz !== S.data.home_tz ? inZone(base, time, tz, S.data.home_tz) : null, day = home?.date ?? base, start = home?.time ?? (time || '00:00');
    const rows = all().map(m => { const t = minutes(start) - m, d = Math.floor(t / DAY); return { date: addDays(day, d), time: hhmm(t - d * DAY), what: timed ? alertWords(m) : daysBefore(parts(m).d) }; });
    if (digest) rows.push({ date: day, time: digest, what: 'morning summary', all: true });
    const { date: today, time: clock } = inZone(new Date().toISOString().slice(0, 10), new Date().toISOString().slice(11, 16), 'UTC', S.data.home_tz);
    out.innerHTML = rows.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).map(r => {
      const over = r.date + r.time < today + clock;
      return `<div class="${over ? 'over' : ''}"${r.all ? ' title="One message a day about everything of that day. Its time is in Settings."' : ''}><b>${short(r.date, true)} ${r.time}</b> <span class="sub">${h(r.what)}${over ? ' (passed)' : ''}</span></div>`;
    }).join('') + (rows.length ? '' : '<span class="sub">No alert for this item.</span>')
      + (on ? '<span class="sub">The same before every date of the series.</span>' : '')
      + (list != null && usual().length ? `<button type="button" class="btn-link" data-alertusual>Back to the usual (${h(alertWords(lead))})</button>` : '')
      + (devices ? '' : '<span class="sub">No device gets alerts yet: turn them on in Settings.</span>');
  }
  const set = next => { list = next && tidy([...new Set(next)].sort((a, b) => a - b)); extra = null; chips(); save(); };

  form.querySelector('.alert-row').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.alert !== undefined) { const m = Number(b.dataset.alert), now = all(); other = false; set(now.includes(m) ? now.filter(x => x !== m) : [...now, m]); box.querySelector(`[data-alert="${m}"]`)?.focus(); }
    else if (b.dataset.alertother !== undefined) { other = true; chips(); box.querySelector('.alert-other input').focus(); }
    else if (b.dataset.alertadd !== undefined) add();
    else if (b.dataset.alertusual !== undefined) { other = false; set(null); }
  });
  const add = () => { other = false; set(extra == null ? list : all()); };
  box.addEventListener('keydown', e => {
    if (!e.target.closest('.alert-other')) return;
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add(); $('.alert-pick [data-alertother]')?.focus(); }
    else if (e.key === 'Escape') { e.stopPropagation(); other = false; set(list); }
  });
  box.addEventListener('input', e => {
    e.stopPropagation();
    if (e.target.closest('.alert-other')) {
      const n = box.querySelector('.alert-other input').value, unit = Number(box.querySelector('.alert-other select')?.value ?? DAY), m = Number(n) * unit - (timed ? 0 : at);
      extra = n !== '' && Number.isInteger(m) && Number(n) >= 0 && m <= LONGEST ? m : null;
      e.target.closest('.alert-other').title = n !== '' && extra == null ? 'At most 4 weeks before' : '';
      box.querySelector('[data-alertadd]').disabled = n !== '' && extra == null;
      save();
    } else if (e.target.type === 'time' && e.target.value) {
      const was = at; at = minutes(e.target.value);
      list = (list ?? []).map(m => (parts(m).at === was ? parts(m).d * DAY - at : m)); if (extra != null) extra += was - at;
      for (const b of box.querySelectorAll('[data-alert]')) if (parts(Number(b.dataset.alert)).at === was) b.dataset.alert = parts(Number(b.dataset.alert)).d * DAY - at;   // (not drawn again: the time is being typed)
      save();
    }
  });
  // the date or time changed: with a time or without one, whole days before stay whole days before
  const changed = e => {
    if (e.target === field || e.target.closest('.alert-pick')) return;
    if (!!val('at_time') !== timed) {
      timed = !timed; other = false;
      const next = list && (timed ? list.map(m => parts(m).d * DAY) : list.filter(m => m >= 0 && m % DAY === 0).map(m => m - at));
      if (list) { set(list.length && !next.length ? null : next); return; }
      chips();
    }
    when();
  };
  form.addEventListener('input', changed); form.addEventListener('change', changed);
  chips(); when();
}
