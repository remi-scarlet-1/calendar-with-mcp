// Phone only (the same width as mobile.css): Schedule's "Nothing earlier" stays hidden until the list is pulled
// down at its very top, and springs back when the finger lifts.
import { phoneMedia as phone } from './util.js';
import { listScroller, offsetIn } from './ui.js';

const lead = () => document.querySelector('#view .list-lead.end');
const MAX = 56, GIVE = 0.45;   // how far it opens at most, and how much of the finger's travel it follows
let y0 = null, pulled = null;

addEventListener('touchstart', e => {
  release();   // a second finger, or a touch whose end never came
  y0 = phone.matches && e.touches.length === 1 && document.scrollingElement.scrollTop <= 0 && lead() && !e.target.closest('#drawer, dialog, .menu') ? e.touches[0].clientY : null;
}, { passive: true });
addEventListener('touchmove', e => {
  if (y0 == null) return;
  const dy = e.touches[0].clientY - y0;
  if (!pulled && (dy <= 0 || document.scrollingElement.scrollTop > 0)) { y0 = null; return; }   // a scroll, not a pull
  pulled = lead(); if (!pulled) return;
  pulled.classList.add('pulling');
  pulled.style.setProperty('--pull', Math.min(MAX, Math.max(0, dy) * GIVE) + 'px');
}, { passive: true });
function release() {
  if (pulled) { pulled.classList.remove('pulling'); pulled.style.setProperty('--pull', '0px'); }
  y0 = null; pulled = null;
}
addEventListener('touchend', release, { passive: true });
addEventListener('touchcancel', release, { passive: true });

// Turning the phone changes every height: the row that was the top line stays it.
let width = innerWidth, top = null;
const note = () => {
  if (innerWidth !== width || !phone.matches) return;                  // turning right now: what was noted before counts
  const sc = listScroller(), row = [...document.querySelectorAll('#view tr.row[data-id]')].find(r => offsetIn(r, sc) > -r.offsetHeight / 2);
  top = row && { id: row.dataset.id, date: row.dataset.date, off: offsetIn(row, sc) };
};
addEventListener('scroll', note, { passive: true, capture: true });
addEventListener('resize', () => {
  if (innerWidth === width) return;
  const was = top;
  const back = () => {
    const sc = listScroller(), row = was && [...document.querySelectorAll(`#view tr.row[data-id="${CSS.escape(was.id)}"]`)].find(r => r.dataset.date === was.date);
    if (row && phone.matches) sc.scrollTop += offsetIn(row, sc) - was.off;
  };
  requestAnimationFrame(() => { back(); requestAnimationFrame(() => { back(); width = innerWidth; note(); }); });
});

// Diagnosis for the home-screen app: tap the "Calendar" title three times for the screen and viewport sizes.
let taps = 0, tapTimer;
document.querySelector('header h1')?.addEventListener('click', () => {
  if (!phone.matches) return;
  clearTimeout(tapTimer); tapTimer = setTimeout(() => { taps = 0; }, 600);
  if (++taps < 3) return; taps = 0;
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
  document.body.append(probe);
  const cs = getComputedStyle(probe), fixedH = probe.getBoundingClientRect().height, vv = window.visualViewport;
  const ins = ['Top', 'Right', 'Bottom', 'Left'].map(k => parseFloat(cs['padding' + k])).join('/');
  probe.remove();
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const box = document.createElement('div');
  box.className = 'diag';
  box.textContent = `screen ${screen.width}×${screen.height} · inner ${innerWidth}×${innerHeight} · visual ${vv ? Math.round(vv.height) : '-'} · fixed ${Math.round(fixedH)} · doc ${document.documentElement.clientHeight} · insets ${ins} · ${standalone ? 'home-screen app' : 'browser'}`;
  box.addEventListener('click', () => box.remove());
  document.body.append(box);
});
