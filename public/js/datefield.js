// Date fields that read and take dd/mm/yyyy, whatever language the browser runs in (its own date input follows
// the system locale, e.g. mm/dd/yyyy). The named <input type="date"> still holds the value (yyyy-mm-dd) for the
// form, keeps its required / min / max and its calendar; it sits invisibly under a text field that shows the day
// as dd/mm/yyyy. The calendar button opens the browser's own picker.
import { h, svg, addDays } from './util.js';
import { S } from './core.js';

export const CAL = svg('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>', 15);
export const toDMY = iso => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
// "3/1/2027", "03.01.2027", "3.1.27" or "2027-01-03" -> "2027-01-03"; without a year ("3.1." or "3/1") the next such day,
// today included, or one of the last `back` days (something is often written down late); also "5 Jan", "tomorrow", "Friday", "+3"; null if it is not a real day
const WEEKDAYS = [['sunday', 'sonntag'], ['monday', 'montag'], ['tuesday', 'dienstag'], ['wednesday', 'mittwoch'], ['thursday', 'donnerstag'], ['friday', 'freitag'], ['saturday', 'samstag', 'sonnabend']];
const toISO = (s, back = 0) => {
  s = s.trim();
  const rel = { heute: 0, today: 0, morgen: 1, tomorrow: 1 }[s.toLowerCase()] ?? s.match(/^\+(\d{1,3})$/)?.[1];
  if (rel !== undefined) return addDays(S.data.today, Number(rel));
  // a weekday, German or English, whole or its first two or three letters: the next one
  const wd = /^(su|mo|tu|we|th|fr|sa|so|di|mi|do)[a-z]*\.?$/i.test(s) && WEEKDAYS.findIndex(all => all.some(w => w.startsWith(s.toLowerCase().replace('.', '')))) ;
  if (wd !== false && wd >= 0) return addDays(S.data.today, (wd - new Date(S.data.today + 'T00:00:00Z').getUTCDay() + 7) % 7 || 7);
  const name = s.match(/^(\d{1,2})[. ]*([a-zä]{3,9})[. ]*(\d{4}|\d\d)?$/i), month = name && 1 + ['jan', 'feb', 'mar', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dez'].indexOf(name[2].toLowerCase().replace('ä', 'a').slice(0, 3).replace('may', 'mai').replace('oct', 'okt').replace('dec', 'dez'));   // "5 Jan", "5. März 2027"
  if (month) return toISO(`${name[1]}/${month}${name[3] ? `/${name[3]}` : ''}`, back);
  const y = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/), short = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-]?$/);
  if (y) return toISO(`${y[3]}/${y[2]}/${y[1]}`);
  if (short) { const t = S.data.today, year = Number(t.slice(0, 4)), from = addDays(t, -back); return [year - 1, year, year + 1, year + 2, year + 3, year + 4].map(n => toISO(`${short[1]}/${short[2]}/${n}`)).find(d => d && d >= from) ?? null; }
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d\d)$/); if (!m) return null;
  if (m[3].length === 2) m[3] = '20' + m[3];
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, t = Date.parse(iso + 'T00:00:00Z');
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== iso) return null;
  return +m[3] >= 1900 && +m[3] <= 2199 ? iso : null;   // a real day in a plausible year: 0261 is a typo, not a date
};

// attrs: extra attributes for the value input (required, max="…", title="…")
export const dateField = (name, value, attrs = '') => `<span class="datefield">` +
  `<input class="date-text" aria-label="Date, dd/mm/yyyy" inputmode="numeric" autocomplete="off" placeholder="dd/mm/yyyy" maxlength="20" value="${toDMY(value)}">` +
  `<input type="date" name="${h(name)}" value="${h(value ?? '')}" tabindex="-1" aria-hidden="true" ${attrs}>` +
  `<button type="button" class="date-pick" tabindex="-1" title="Pick a day">${CAL}</button></span>`;

// set a field from code (the text follows, and the form hears an input)
export function setDate(input, iso) {
  input.value = iso ?? '';
  input.closest('.datefield').querySelector('.date-text').value = toDMY(iso);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

// capture: runs before the form's own input listeners, so they already see the new value
document.addEventListener('input', e => {
  const el = e.target, f = el.closest?.('.datefield'); if (!f) return;
  const text = f.querySelector('.date-text'), val = f.querySelector('input[type=date]');
  if (el === val) { text.value = toDMY(val.value); text.setCustomValidity(''); return; }   // picked in the calendar
  // typing: digits only, the slashes come by themselves (a phone's number pad has none)
  // only for plain digits typed at the end: separators of your own ("3/1/2027"), a paste or a correction in the middle stay as they are
  if (e.inputType === 'insertText' && text.selectionStart === text.value.length && /^(\d{3}|\d\d\/\d{3})$/.test(text.value))
    text.value = `${text.value.slice(0, -1)}/${text.value.slice(-1)}`;
  const iso = text.value.trim() ? toISO(text.value, ['at_date', 'end_date', 'since'].includes(val.name) ? 31 : 0) : '';
  val.value = iso ?? '';
  text.setCustomValidity(iso === null ? 'Enter a real day as dd/mm/yyyy (the year can be left out)' : '');
}, true);
document.addEventListener('focusout', e => {
  const text = e.target.closest?.('.datefield')?.querySelector('.date-text');
  if (text === e.target && text.validity.valid) text.value = toDMY(text.nextElementSibling.value);   // "3/1/2027" -> "03/01/2027"
});
document.addEventListener('click', e => {
  const b = e.target.closest('.date-pick'); if (!b) return;
  try { b.previousElementSibling.showPicker(); } catch { b.parentNode.querySelector('.date-text').focus(); }
});
