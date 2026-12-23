// Calendar helpers. Dates are ISO strings (YYYY-MM-DD); "today" is in the home time zone (HOME_TZ).
import { config } from './config.js';
const TZ = config.tz;

export function today(tz = TZ, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const toUTC = d => { const [y, m, dd] = d.split('-').map(Number); return Date.UTC(y, m - 1, dd); };
const fromUTC = ms => new Date(ms).toISOString().slice(0, 10);

export function addDays(d, n) { return fromUTC(toUTC(d) + n * 86400000); }
export function diffDays(a, b) { return Math.round((toUTC(a) - toUTC(b)) / 86400000); }
export function weekday(d) { return new Date(toUTC(d)).getUTCDay(); } // 0 = Sunday
export function endOfWeek(d) { return addDays(d, (7 - weekday(d)) % 7); } // Sunday

// Same arithmetic as the schema's occurrence trigger: k-th date = start + k*every units, counted from the start
// (the 31st is the last day of a shorter month, and the 31st again after it).
export function nth(start, unit, every, k) {
  if (unit === 'weekday') { const w = weekday(start) - 1 + k; return addDays(start, k + 2 * Math.floor(w / 5)); }   // Monday to Friday; start is one of them
  if (unit === 'day') return addDays(start, k * every);
  if (unit === 'week') return addDays(start, k * every * 7);
  const [y, m, d] = start.split('-').map(Number);
  const months = unit === 'month' ? k * every : k * every * 12;
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return fromUTC(Date.UTC(y, m - 1 + months, Math.min(d, last)));
}

// Dates of a series within [from, to] (inclusive), at most `max`.
export function seriesDates(start, unit, every, until, from, to, max = 400) {
  const out = [];
  let k = 0;
  if (unit === 'day' || unit === 'week') {
    const step = unit === 'day' ? every : every * 7;
    k = Math.max(0, Math.ceil(diffDays(from, start) / step));
  } else if (unit === 'weekday') k = Math.max(0, Math.floor(diffDays(from, start) / 7) * 5 - 5);
  for (; out.length < max; k++) {
    const d = nth(start, unit, every, k);
    if ((until && d > until) || d > to) break;
    if (d >= from) out.push(d);
    if (k > 100000) break;
  }
  return out;
}

// Wall-clock time in one zone -> the same instant in another (default: the home zone). Times are 'HH:MM'.
// Returns { date, time }. Without a time there is nothing to convert (all-day dates stay as they are).
const offsetMin = (ms, tz) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return (Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(ms / 60000) * 60000) / 60000;
};
export function zonedInstant(date, time, tz) {
  const [y, m, d] = date.split('-').map(Number), [hh, mm] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let ms = wall - offsetMin(wall, tz) * 60000;
  ms = wall - offsetMin(ms, tz) * 60000;            // second pass settles DST edges
  return ms;
}
export function toZone(date, time, fromTz, toTz = TZ) {
  if (!date || !time || !fromTz || fromTz === toTz) return { date, time };
  const ms = zonedInstant(date, time, fromTz);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: toTz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
// a zone's short name for display: 'America/New_York' -> 'New York'
export const tzShort = tz => tz.split('/').pop().replaceAll('_', ' ');
export const validZone = tz => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
