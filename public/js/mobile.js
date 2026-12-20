// Phone only (the same width as mobile.css): Schedule's "Nothing earlier" stays hidden until the list is pulled
// down at its very top, and springs back when the finger lifts.
const phone = matchMedia('(width <= 700px)');
const lead = () => document.querySelector('#view .list-lead.end');
const MAX = 56, GIVE = 0.45;   // how far it opens at most, and how much of the finger's travel it follows
let y0 = null, pulled = null;

addEventListener('touchstart', e => {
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
const release = () => {
  if (pulled) { pulled.classList.remove('pulling'); pulled.style.setProperty('--pull', '0px'); }
  y0 = null; pulled = null;
};
addEventListener('touchend', release, { passive: true });
addEventListener('touchcancel', release, { passive: true });
