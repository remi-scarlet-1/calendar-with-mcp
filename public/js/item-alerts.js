// The Alerts row of a scheduled item: the general reminder (Settings), none, or its own ones, each a chip to switch.
// The hidden field holds what is saved: "null" (general) or the list of minutes before the start ([] = none).
// An all-day item starts at midnight, so its alerts come at 09:00 on the days before (900 = the day before, -540 = that day).
import { h } from './util.js';
import { S } from './core.js';

const TIMED = [[0, 'At the start'], [10, '10 min'], [30, '30 min'], [60, '1 h'], [120, '2 h'], [1440, '1 day'], [4320, '3 days'], [10080, '1 week']];
const ALLDAY = [[-540, '09:00 that day'], [900, 'the day before'], [3780, '3 days'], [9540, '1 week']];
// switching between a time and all day keeps the choices that mean the same
const SAME = [[0, -540], [1440, 900], [4320, 3780], [10080, 9540]];
const words = m => (m < 0 ? `${String(Math.floor(-m / 60)).padStart(2, '0')}:${String(-m % 60).padStart(2, '0')} that day` : m % 1440 === 0 && m ? `${m / 1440} days` : m % 60 === 0 && m ? `${m / 60} h` : `${m} min`);

export const alertWords = m => [...TIMED, ...ALLDAY].find(([v]) => v === m)?.[1] ?? words(m);
export const alertPicker = list => `<input type="hidden" name="alerts" value="${h(JSON.stringify(list))}"><span class="tags alert-pick"></span>`;

export function wireAlerts(form) {
  const field = form.querySelector('[name=alerts]'), box = form.querySelector('.alert-pick'), time = form.querySelector('[name=at_time]');
  let timed = !!time.value;
  const get = () => JSON.parse(field.value);
  const draw = () => {
    const list = get(), opts = [...(timed ? TIMED : ALLDAY)], { lead_min: lead, devices } = S.data.alerts;
    for (const m of list ?? []) if (!opts.some(([v]) => v === m)) opts.push([m, words(m)]);   // one an agent set
    opts.sort((a, b) => a[0] - b[0]);
    const general = timed ? (lead == null ? 'off' : lead === 0 ? 'at the start' : TIMED.find(([v]) => v === lead)?.[1] ?? words(lead)) : 'morning summary';
    const chip = (v, label, on, tip) => `<button type="button" class="chip" data-alert="${v}" aria-pressed="${on}" title="${tip}">${label}</button>`;
    box.innerHTML = chip('general', `Usual <span class="sub">${h(general)}</span>`, list == null, 'What Settings says for every item') + chip('none', 'None', list?.length === 0, 'No alert for this item')
      + opts.map(([v, l]) => chip(v, h(l), !!list?.includes(v), 'Its own alert, before it starts')).join('')
      + (devices || list == null ? '' : '<span class="sub">No device gets alerts yet: turn them on in Settings.</span>');
  };
  const set = list => { field.value = JSON.stringify(list); draw(); field.dispatchEvent(new Event('input', { bubbles: true })); };
  box.addEventListener('click', e => {
    const v = e.target.closest('[data-alert]')?.dataset.alert; if (v === undefined) return;
    if (v === 'general') return set(null);
    if (v === 'none') return set([]);
    const list = get() ?? [], next = list.includes(Number(v)) ? list.filter(m => m !== Number(v)) : [...list, Number(v)].sort((a, b) => a - b);
    set(next.length ? next : null);
  });
  time.addEventListener('input', () => {
    if (!!time.value === timed) return;
    timed = !timed;
    const list = get(), to = timed ? 0 : 1;
    if (list?.length) { const next = [...new Set(list.map(m => SAME.find(p => p[1 - to] === m)?.[to]).filter(m => m !== undefined))]; set(next.length ? next : null); } else draw();
  });
  draw();
}
