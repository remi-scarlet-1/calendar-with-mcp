// Phone only (the same width as mobile.css): Schedule's "Nothing earlier" stays hidden until the list is pulled
// down at its very top, and springs back when the finger lifts.
import { phoneMedia as phone } from './util.js';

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
