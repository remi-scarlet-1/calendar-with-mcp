// Small helpers with no app state: DOM, escaping, icons, dates.
export const $ = s => document.querySelector(s);
export const $$ = s => [...document.querySelectorAll(s)];
export const h = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const el = (tag, className, html = '') => Object.assign(document.createElement(tag), { className, innerHTML: html });

// breakpoints, as in css/tokens.css
export const phoneMedia = matchMedia('(width <= 700px), (height <= 500px) and (pointer: coarse)');   // held upright or on its side
export const isDesktop = () => matchMedia('(width >= 900px)').matches && !phoneMedia.matches;
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// icons: 24×24 stroke icons
export const svg = (d, size = 16, stroke = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const I = {
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'),
  caret: svg('<path d="M7 10l5 5 5-5"/>', 14),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 15),
  x: svg('<path d="M7 7l10 10M17 7L7 17"/>', 14),
  copy: svg('<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>', 14),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 14),
  undo: svg('<path d="M9 7L4.5 11.5 9 16"/><path d="M5 11.5h9.5a5 5 0 0 1 0 10H12"/>', 14),
};

// dates are 'YYYY-MM-DD' strings, compared as text; arithmetic in UTC so no time zone shifts them
export const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const UNIT_SHORT = { day: 'd', week: 'w', month: 'mo', year: 'y' };
export const everyShort = i => (i.unit === 'weekday' ? 'Mo–Fr' : i.every + UNIT_SHORT[i.unit]);
const utc = d => new Date(d + 'T00:00:00Z');
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export const days = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);
export const monday = d => addDays(d, -((utc(d).getUTCDay() + 6) % 7));
// "Tue 22 Dec" (year added when far from today)
export const fmtShort = (d, today, weekday) => (d ? `${weekday ? WD[utc(d).getUTCDay()] + ' ' : ''}${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}${Math.abs(days(d, today)) > 300 ? ' ' + d.slice(0, 4) : ''}` : '');
// a moment ('2026-12-20T13:04:05.123Z') on this computer's clock: its day ('YYYY-MM-DD') and its time ('14:04')
const pad = n => String(n).padStart(2, '0');
export const localDay = at => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const localTime = at => { const d = new Date(at); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
// the phone numbers, e-mail and web addresses in a text, as links to tap
export function reachLinks(text) {
  const all = String(text ?? '').match(/https?:\/\/[^\s<>"')\]]+|www\.[^\s<>"')\]]+|[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}|(?<![\d.])(?:\+|0)[\d][\d ()/-]{4,}\d/gi) ?? [];
  return all.map(s => { s = s.replace(/[.,;:]+$/, ''); const web = /^(http|www\.)/i.test(s); return `<a class="reach" href="${h(web ? s.replace(/^www/i, 'https://www') : s.includes('@') ? 'mailto:' + s : 'tel:' + s.replace(/[^\d+]/g, ''))}"${web ? ' target="_blank" rel="noopener noreferrer"' : ''}>${h(s.replace(/^https?:\/\/(www\.)?/, ''))}${web ? ' ↗' : ''}</a>`; }).filter((a, k, all) => all.indexOf(a) === k).join(' ');
}
// a wall-clock time in one time zone, in another: { date, time }, or null for a zone that does not exist
export function inZone(date, time, from, to) {
  try {
    const wall = Date.parse(`${date}T${time}:00Z`);
    const say = (ms, tz) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(new Date(ms));   // "2027-01-14 17:00"
    const off = ms => Date.parse(say(ms, from).replace(' ', 'T') + ':00Z') - ms;
    let ms = wall - off(wall); ms = wall - off(ms);                  // the second pass settles the change to summer time
    const [d, t] = say(ms, to).split(' ');
    return { date: d, time: t };
  } catch { return null; }
}
// for comparing words: accents and umlauts don't matter ("uber" and "ueber" are both "über")
export const plain = s => s.toLowerCase().replaceAll('ß', 'ss').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
export const german = s => plain(s.toLowerCase().replaceAll('ä', 'ae').replaceAll('ö', 'oe').replaceAll('ü', 'ue'));
