// Alerts on this device (Settings): turn them on or off, a test, when they come, and the other devices that get them.
// On an iPhone they work only for the app on the home screen, and only after a tap allowed them.
import { h } from './util.js';
import { S, api, load, toast, fail, render, short } from './core.js';
import { pane } from './pane.js';

const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const can = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const subscription = async () => (can() ? (await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription()) ?? null : null);
const deviceName = () => {
  const ua = navigator.userAgent, os = /iPhone/.test(ua) ? 'iPhone' : iOS ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : 'Computer';
  const app = /Edg\//.test(ua) ? 'Edge' : /Firefox/.test(ua) ? 'Firefox' : /Chrome/.test(ua) ? 'Chrome' : 'Safari';
  return iOS ? os : `${app} on ${os}`;
};

const LEAD = [['', 'Off'], ['0', 'At the time'], ['10', '10 min before'], ['30', '30 min before'], ['60', '1 h before'], ['120', '2 h before'], ['1440', '1 day before']];
let state = null, mine = null;
export async function alertsCard() {
  [state, mine] = await Promise.all([api('/api/push'), subscription()]);
  const here = mine && state.devices.find(d => d.endpoint === mine.endpoint), others = state.devices.filter(d => d !== here);
  const why = !can() ? (iOS && !standalone() ? 'Add Calendar to your home screen (Share, Add to Home Screen) and open it there to turn on alerts.' : 'This browser can’t show alerts (they need https and a recent version).')
    : Notification.permission === 'denied' ? 'Alerts are blocked for Calendar. Allow them in the notification settings of this device, then come back.' : '';
  const lead = String(state.lead_min ?? ''), opts = LEAD.some(([v]) => v === lead) ? LEAD : [...LEAD, [lead, `${lead} min before`]];
  return `<div class="lead-h">Alerts</div><div class="connect alerts">
    <span class="flabel">This device</span><span>${here ? 'Alerts are on' : why ? `<span class="sub">${why}</span>` : 'Alerts are off'}</span>
    <span class="acts">${here ? '<button type="button" class="btn btn-sm" data-alerts="test">Send a test</button><button type="button" class="btn btn-sm" data-alerts="off">Turn off</button>' : why ? '' : '<button type="button" class="btn btn-sm" data-alerts="on">Turn on</button>'}</span>
    <span class="flabel">Morning summary</span><span class="when"><input type="time" name="digest_time" value="${h(state.digest_time ?? '')}" aria-label="Time of the morning summary"><span class="sub">one message a day: what is on that day and the next, and how much is overdue, to follow up or without a date. Empty = off</span></span><span></span>
    <span class="flabel">Before each item</span><span class="when"><select name="lead_min" aria-label="Reminder before items with a time">${opts.map(([v, l]) => `<option value="${v}" ${v === lead ? 'selected' : ''}>${l}</option>`).join('')}</select><span class="sub">if it has a time. In its details an item can have other alerts instead</span></span><span></span>
    ${others.map(d => `<span class="flabel">Also on</span><span>${h(d.name)} <span class="sub">since ${h(short(d.created_at.slice(0, 10)))}</span></span><span class="acts"><button type="button" class="btn btn-sm" data-alerts="remove" data-device="${d.id}">Remove</button></span>`).join('')}
  </div>`;
}

const bytes = s => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
async function turnOn() {
  // asked first, in the tap itself: an iPhone refuses the question once anything else was waited for
  if (await Notification.requestPermission() !== 'granted') { await render(); throw new Error('Alerts were not allowed'); }
  await navigator.serviceWorker.register('/sw.js');
  const reg = await navigator.serviceWorker.ready;
  const options = { userVisibleOnly: true, applicationServerKey: bytes(state.public_key) };
  let sub;
  try { sub = await reg.pushManager.subscribe(options); }
  catch (e) {   // an old subscription made with another server key is in the way
    const old = await reg.pushManager.getSubscription(); if (!old) throw e;
    await old.unsubscribe(); sub = await reg.pushManager.subscribe(options);
  }
  await api('/api/push/devices', { ...sub.toJSON(), name: deviceName() });
  await sendTest(sub.endpoint);
}
async function sendTest(endpoint) {
  const { devices } = await api('/api/push'), d = devices.find(x => x.endpoint === endpoint);
  const [r] = (await api('/api/push/test', { id: d?.id })).results;
  if (!r?.ok) throw new Error(`The test did not go out: ${r?.error ?? (r?.gone ? 'this device is no longer registered, turn alerts on again' : `the push service answered ${r?.status ?? 'nothing'}`)}`);
  toast('Test sent. It should appear in a moment');
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-alerts]'); if (!b) return;
  const what = b.dataset.alerts; b.disabled = true;
  try {
    if (what === 'on') await turnOn();
    else if (what === 'test') await sendTest(mine.endpoint);
    else if (what === 'off') { const d = state.devices.find(x => x.endpoint === mine.endpoint); await mine.unsubscribe(); if (d) await api(`/api/push/devices/${d.id}/delete`, {}); toast('Alerts are off on this device'); }
    else { await api(`/api/push/devices/${b.dataset.device}/delete`, {}); toast('Removed'); }
  } catch (err) { fail(err); }
  if (S.tab === 'settings') render();
});
document.addEventListener('change', async e => {
  if (!e.target.closest('.alerts')) return;
  try { await api('/api/push/settings', { [e.target.name]: e.target.value }); await load(); pane.catchUp(); toast('Saved'); } catch (err) { fail(err); }
});

// an alert was tapped: show its item, also when that tap started the app (/?item=12)
const show = id => { if (id != null && S.itemMap[id]) pane.select(id); };
navigator.serviceWorker?.addEventListener('message', e => show(e.data?.item));
export function openFromAlert() {
  const id = new URLSearchParams(location.search).get('item'); if (!id) return;
  history.replaceState(null, '', '/'); show(id);
}
