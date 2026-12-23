// Alerts on the user's devices (Web Push): a morning summary, a reminder before every item with a time, and the alerts
// an item has of its own instead (schedules.own_alerts).
// Each device's browser gives an address at its maker's push service (Apple, Google, Mozilla, Microsoft) and two keys. A message is
// encrypted for that device alone (RFC 8291, aes128gcm) and signed with this server's own key pair (VAPID, RFC 8292),
// so the push service sees when something is sent, never what. Nothing is sent, and no key made, until a device is added.
import crypto from 'node:crypto';
import { config } from './config.js';
import { DbError } from './db.js';
import { today, addDays, diffDays, toZone, zonedInstant } from './dates.js';

const b64 = b => Buffer.from(b).toString('base64url'), un64 = s => Buffer.from(String(s ?? ''), 'base64url');

// ── the messages ──
const hmac = (key, ...data) => { const h = crypto.createHmac('sha256', key); data.forEach(d => h.update(d)); return h.digest(); };
const expand = (prk, info, n) => hmac(prk, info, Buffer.from([1])).subarray(0, n);

// the body of a push request; salt and ephemeral key (an ECDH object) are only passed by the tests
export function encrypt(text, { p256dh, auth }, { salt = crypto.randomBytes(16), ecdh } = {}) {
  if (!ecdh) { ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys(); }
  const device = un64(p256dh), mine = ecdh.getPublicKey();
  const ikm = expand(hmac(un64(auth), ecdh.computeSecret(device)), Buffer.concat([Buffer.from('WebPush: info\0'), device, mine]), 32);
  const prk = hmac(salt, ikm);
  const c = crypto.createCipheriv('aes-128-gcm', expand(prk, 'Content-Encoding: aes128gcm\0', 16), expand(prk, 'Content-Encoding: nonce\0', 12));
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
}

// the signed statement of who sends it: a short-lived ES256 token for that push service
export function vapidHeader(endpoint, { public_key, private_key }, now = Date.now()) {
  const pub = un64(public_key);
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: private_key, x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) } });
  const part = o => b64(JSON.stringify(o));
  const head = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: config.pushContact })}`;
  return `vapid t=${head}.${b64(crypto.sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' }))}, k=${public_key}`;
}

// ── settings and devices ──
function settings(store) {
  const s = store.get('SELECT * FROM push_settings WHERE id = 1');
  if (s) return s;
  const e = crypto.createECDH('prime256v1'); e.generateKeys();
  const d = Buffer.alloc(32); e.getPrivateKey().copy(d, 32 - e.getPrivateKey().length);   // always 32 bytes
  store.run('INSERT INTO push_settings(id, public_key, private_key) VALUES (1, ?, ?)', b64(e.getPublicKey()), b64(d));
  return store.get('SELECT * FROM push_settings WHERE id = 1');
}
export function pushState(store) {
  const { public_key, digest_time, lead_min } = settings(store);
  return { public_key, digest_time, lead_min, devices: store.all('SELECT id, name, endpoint, created_at FROM push_devices ORDER BY id') };
}
export function savePushSettings(store, b) {
  const s = settings(store), time = b.digest_time === undefined ? s.digest_time : b.digest_time || null;
  const lead = b.lead_min === undefined ? s.lead_min : b.lead_min === null || b.lead_min === '' ? null : Number(b.lead_min);
  if (time != null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new DbError('the summary needs a time like 08:00');
  if (lead != null && !(Number.isInteger(lead) && lead >= 0 && lead <= 1440)) throw new DbError('remind 0 to 1440 minutes before');
  store.run('UPDATE push_settings SET digest_time = ?, lead_min = ? WHERE id = 1', time, lead);
  return pushState(store);
}

// only the browser makers' push services: the server must not be made to call any other address
const SERVICES = /^(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
export function addDevice(store, { endpoint, keys, name } = {}) {
  let u; try { u = new URL(endpoint); } catch { throw new DbError('this browser gave no push address'); }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || !SERVICES.test(u.hostname) || u.href.length > 1000) throw new DbError('alerts work with the push services of Apple, Google, Mozilla and Microsoft only');
  const dh = un64(keys?.p256dh), auth = un64(keys?.auth);
  try { crypto.ECDH.convertKey(dh, 'prime256v1'); } catch { dh.fill(0); }
  if (dh.length !== 65 || dh[0] !== 4 || auth.length !== 16) throw new DbError('this browser gave no usable keys');
  if (store.get('SELECT count(*) AS n FROM push_devices WHERE endpoint <> ?', u.href).n >= 20) throw new DbError('20 devices get alerts already: remove one first');
  store.run(`INSERT INTO push_devices(endpoint, p256dh, auth, name) VALUES (?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, name = excluded.name`, u.href, b64(dh), b64(auth), String(name ?? '').trim().slice(0, 60) || 'Device');
  return pushState(store);
}
export function removeDevice(store, id) { store.run('DELETE FROM push_devices WHERE id = ?', Number(id)); return pushState(store); }

// ── sending ──
// message: { title, body, tag, item }. To every device (or one); a device its service no longer knows is removed.
export async function push(store, message, { id, ttl = 6 * 3600, post = fetch } = {}) {
  const keys = settings(store), text = JSON.stringify(message);
  const devices = store.all('SELECT * FROM push_devices WHERE ? IS NULL OR id = ?', id ?? null, id ?? null);
  return Promise.all(devices.map(async d => {
    try {
      const r = await post(d.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), body: encrypt(text, d),
        headers: { authorization: vapidHeader(d.endpoint, keys), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(ttl), urgency: 'high' } });
      if (r.status === 404 || r.status === 410) { store.run('DELETE FROM push_devices WHERE id = ?', d.id); return { name: d.name, ok: false, gone: true }; }
      if (!r.ok) console.error(`alert to ${d.name}: ${r.status} ${(await r.text()).slice(0, 200)}`);
      return { name: d.name, ok: r.ok, status: r.status };
    } catch (e) { console.error(`alert to ${d.name}: ${e.message}`); return { name: d.name, ok: false, error: 'the push service could not be reached' }; }
  }));
}

// ── what is due ──
const LATE = 3 * 60;   // minutes: a summary missed by more than this (the server was off) is skipped, not sent in the evening
const dayName = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const minutes = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const some = (list, n) => [...list.slice(0, n), ...(list.length > n ? [`and ${list.length - n} more`] : [])].join('\n');

// the morning summary, or null when there is nothing to say
export function digest(domain) {
  const o = domain.overview(0), t = o.today;
  const now = domain.agenda({ from: t, to: t }).items, tomorrow = domain.agenda({ from: addDays(t, 1), to: addDays(t, 1) }).items;
  const lines = now.filter(i => !i.missed).map(i => `${i.time ? i.time + ' ' : ''}${i.title}`);
  const more = [[o.overdue_commitments.length, 'overdue'], [o.follow_ups_due_today_or_earlier.length, 'to follow up'], [o.steps_needing_a_date.length, 'without a date']]
    .filter(([n]) => n).map(([n, what]) => `${n} ${what}`);
  const next = tomorrow.filter(i => i.date > t).map(i => i.title);
  if (!lines.length && !more.length && !next.length) return null;
  // every item is named; only a day too full for one message (a push service takes 4 KB) ends in "and n more"
  const text = n => [lines.length ? some(lines, n) : 'Nothing due today', next.length ? `Tomorrow: ${next.slice(0, n).join(', ')}${next.length > n ? ` and ${next.length - n} more` : ''}` : '', more.join(', ')].filter(Boolean).join('\n');
  let n = Math.max(lines.length, next.length), body = text(n);
  while (n > 1 && Buffer.byteLength(JSON.stringify(body)) > 3000) body = text(--n);
  return { title: lines.length ? `Today: ${lines.length} item${lines.length > 1 ? 's' : ''}` : 'Today', body, tag: 'digest' };
}

// the alerts due at `now` that were not sent yet: [{ key, message, ttl }]
export function dueAlerts(store, domain, now = new Date()) {
  const s = settings(store), t = today(undefined, now), out = [];
  const clock = toZone(now.toISOString().slice(0, 10), now.toISOString().slice(11, 16), 'UTC').time;
  const sent = key => !!store.get('SELECT 1 AS x FROM push_sent WHERE key = ?', key);
  if (s.digest_time) {
    const late = minutes(clock) - minutes(s.digest_time), key = `digest:${t}`;
    if (late >= 0 && late <= LATE && !sent(key)) { const message = digest(domain); if (message) out.push({ key, message, ttl: 6 * 3600 }); }
  }
  const own = Object.fromEntries(domain.items().filter(i => i.alerts).map(i => [i.id, i.alerts])), longest = Math.max(s.lead_min ?? 0, 0, ...Object.values(own).flat());
  for (const i of domain.agenda({ from: t, to: addDays(t, Math.ceil(longest / 1440) + 1) }).items) {
    const leads = own[i.id] ?? (i.time && s.lead_min != null ? [s.lead_min] : []);
    // when an alert comes: on a day before, and of all-day items, by the clock on the wall (also across the change to summer time)
    const comes = m => { const wall = i.time ? minutes(i.time) - m : -m, d = Math.floor(wall / 1440); return i.time && (d === 0 || m <= 180) ? left - m : (zonedInstant(addDays(i.date, d), hhmm(wall - d * 1440), config.tz) - now.getTime()) / 60_000; };
    const left = (zonedInstant(i.date, i.time ?? '00:00', config.tz) - now.getTime()) / 60_000;   // minutes until it starts
    if (i.time && left <= -1) continue;                                                             // an all-day item is on until its day is over
    // of several that came due since the last check (the server was off) only the latest is sent
    const due = leads.filter(m => comes(m) <= 0 && -comes(m) <= LATE).map(m => [m, `item:${i.id}:${i.date}T${i.time ?? ''}:${m}`]).filter(([, key]) => !sent(key)).sort((a, b) => a[0] - b[0]);
    if (!due.length) continue;
    const min = Math.max(0, Math.round(left)), days = diffDays(i.date, t);
    const day = days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days (${dayName(i.date)})`;
    const when = i.time ? `${i.time} · ${min < 1 ? 'now' : min < 120 ? `in ${min} min` : days ? day : `in ${Math.round(min / 60)} h`}` : day[0].toUpperCase() + day.slice(1);
    out.push({ key: due[0][1], also: due.slice(1).map(([, key]) => key), ttl: Math.max(60, Math.round((i.time ? left : 6 * 60) * 60)), message: { title: i.title, body: [when, i.summary].filter(Boolean).join('\n'), tag: `item-${i.id}`, item: i.id } });
  }
  return out;
}

// checks every half minute; each alert is noted before it is sent, so it can be missed but never repeats
export async function sendDue(store, domain, { now, post } = {}) {
  if (!store.get('SELECT 1 AS x FROM push_devices')) return;
  for (const a of dueAlerts(store, domain, now)) {
    for (const key of [a.key, ...(a.also ?? [])]) store.run('INSERT OR IGNORE INTO push_sent(key) VALUES (?)', key);
    await push(store, a.message, { ttl: a.ttl, post });
  }
  store.run("DELETE FROM push_sent WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days')");
}
export function startAlerts(store, domain) {
  let busy = false;
  const tick = async () => { if (busy) return; busy = true; try { await sendDue(store, domain); } catch (e) { console.error('alerts:', e); } finally { busy = false; } };
  setInterval(tick, 30_000).unref();
}
