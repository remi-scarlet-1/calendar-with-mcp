// Alerts: the encryption against the standard's own example, who may be written to, and what is sent when.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Store } from '../src/db.js';
import { Domain } from '../src/domain.js';
import { createItem, updateItem, setWait, setOccurrence } from '../src/writes.js';
import { encrypt, vapidHeader, pushState, savePushSettings, addDevice, removeDevice, digest, dueAlerts, sendDue, push } from '../src/push.js';
import { today, addDays } from '../src/dates.js';
import { execFileSync } from 'node:child_process';

const un64 = s => Buffer.from(s, 'base64url');
function device(endpoint = 'https://web.push.apple.com/abc') {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, sub: { endpoint, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') }, name: 'Phone' } };
}
// what a browser does with a message (written against RFC 8188 and 8291, with Node's own HKDF)
function decrypt(body, { ecdh, auth }) {
  const salt = body.subarray(0, 16), n = body[20], key = body.subarray(21, 21 + n), data = body.subarray(21 + n);
  const ikm = crypto.hkdfSync('sha256', ecdh.computeSecret(key), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), key]), 32);
  const part = (info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, `Content-Encoding: ${info}\0`, len));
  const d = crypto.createDecipheriv('aes-128-gcm', part('aes128gcm', 16), part('nonce', 12)); d.setAuthTag(data.subarray(-16));
  const out = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
  assert.equal(out.at(-1), 2);
  return out.subarray(0, -1).toString();
}

test('the encryption matches the example in RFC 8291 and opens with an independent reader', () => {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.setPrivateKey(un64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'));
  const body = encrypt('When I grow up, I want to be a watermelon', { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    { salt: un64('DGv6ra1nlYgDCS1FRnbzlw'), ecdh });
  assert.equal(body.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  const d = device();
  assert.equal(decrypt(encrypt('Größe ✓', d.sub.keys), d), 'Größe ✓');
});

test('each message is signed with a key that stays the same, for its push service, for less than a day', () => {
  const s = new Store(':memory:'), { public_key } = pushState(s), keys = s.get('SELECT * FROM push_settings');
  assert.equal(pushState(s).public_key, public_key);
  assert.ok(!JSON.stringify(pushState(s)).includes(keys.private_key));
  const [, t, k] = /^vapid t=(\S+), k=(\S+)$/.exec(vapidHeader('https://web.push.apple.com/x/y', keys));
  const [h, p, sig] = t.split('.'), pub = un64(k), claims = JSON.parse(un64(p));
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, un64(sig)));
  assert.equal(claims.aud, 'https://web.push.apple.com'); assert.match(claims.sub, /^mailto:\S+$/);
  assert.ok(claims.exp - Date.now() / 1000 < 86400);
});

test('only the push services of browser makers can be registered; settings are checked', () => {
  const s = new Store(':memory:');
  for (const e of ['http://web.push.apple.com/a', 'https://192.168.0.1/a', 'https://localhost/', 'https://web.push.apple.com.evil.example/a', 'https://web.push.apple.com:8443/a', 'https://u:p@fcm.googleapis.com/a', 'nonsense', undefined])
    assert.throws(() => addDevice(s, device(e).sub.endpoint === undefined ? {} : { ...device().sub, endpoint: e }), /push/);
  assert.throws(() => addDevice(s, { ...device().sub, keys: { p256dh: 'AAAA', auth: 'AAAA' } }), /keys/);
  const { sub } = device();
  addDevice(s, sub); addDevice(s, { ...sub, name: 'Again' });
  assert.deepEqual(pushState(s).devices.map(d => d.name), ['Again']);
  for (const bad of [{ digest_time: '25:00' }, { digest_time: '8' }, { lead_min: -1 }, { lead_min: 'x' }]) assert.throws(() => savePushSettings(s, bad), /summary|remind/);
  assert.equal(savePushSettings(s, { digest_time: '' }).digest_time, null); assert.equal(savePushSettings(s, { lead_min: '30' }).lead_min, 30);
  assert.equal(removeDevice(s, 1).devices.length, 0);
});

test('one summary in the morning and one reminder before a time, never twice; a lost device is dropped', async () => {
  const s = new Store(':memory:'), d = new Domain(s), t = today(), web = f => s.tx('web', f), dev = device();
  const at = hhmm => new Date(`${t}T${hhmm}:00Z`);   // HOME_TZ is UTC in the tests
  const log = [], post = async (url, o) => { log.push(JSON.parse(decrypt(o.body, dev))); return new Response('', { status: 201 }); };
  const tick = hhmm => sendDue(s, d, { now: at(hhmm), post });
  const id = web(() => createItem(s, { title: 'Interview', summary: 'Room 4', schedule: { kind: 'event', at_date: t, at_time: '15:00' } }));
  web(() => createItem(s, { title: 'Late', schedule: { kind: 'aim', at_date: addDays(t, -3) } }));
  await tick('08:10'); assert.equal(log.length, 0);                  // no device: nothing happens
  addDevice(s, dev.sub);
  await tick('07:59'); assert.equal(log.length, 0);
  await tick('08:00'); await tick('08:01');
  assert.equal(log.length, 1); assert.equal(log[0].title, 'Today: 1 item'); assert.match(log[0].body, /15:00 Interview[^]*1 overdue/);
  await tick('13:59'); assert.equal(log.length, 1);
  await tick('14:00'); await tick('14:30');
  assert.equal(log.length, 2); assert.equal(log[1].title, 'Interview'); assert.match(log[1].body, /15:00 · in 60 min\nRoom 4/); assert.equal(log[1].item, id);
  web(() => updateItem(s, id, { schedule: { kind: 'event', at_date: t, at_time: '16:00' } }));
  await tick('15:30'); assert.equal(log.length, 3);                  // moved: reminded again
  web(() => updateItem(s, id, { state: 'done', schedule: { kind: 'event', at_date: t, at_time: '17:00' } }));
  assert.equal(dueAlerts(s, d, at('16:30')).length, 0);              // done: silent
  assert.equal((await push(s, { title: 'x' }, { post: async () => new Response('', { status: 410 }) }))[0].gone, true);
  assert.equal(pushState(s).devices.length, 0);
});

test("an item's own alerts replace the general reminder; each goes once, moved dates count, all-day items too", () => {
  const s = new Store(':memory:'), d = new Domain(s), web = fn => s.tx('web', fn), t = today(), day = addDays(t, 7);
  savePushSettings(s, { digest_time: '' });
  const at = (on, time) => new Date(`${on}T${time}:00Z`), titles = now => dueAlerts(s, d, now).map(a => `${a.message.title}: ${a.message.body}`);
  const send = now => { for (const a of dueAlerts(s, d, now)) for (const k of [a.key, ...a.also]) s.run('INSERT INTO push_sent(key) VALUES (?)', k); };
  web(() => createItem(s, { title: 'Exam', schedule: { kind: 'event', at_date: day, at_time: '14:00' }, alerts: [10080, 30] }));
  web(() => createItem(s, { title: 'Quiet', schedule: { kind: 'event', at_date: day, at_time: '14:00' }, alerts: [] }));
  web(() => createItem(s, { title: 'Form', schedule: { kind: 'due', at_date: day }, alerts: [900, -540] }));
  assert.match(titles(at(t, '14:05'))[0], /^Exam: 14:00 · in 7 days/); send(at(t, '14:05')); assert.deepEqual(titles(at(t, '14:06')), []);
  assert.deepEqual(titles(at(t, '18:00')), []);                                                   // hours late: skipped
  assert.deepEqual(titles(at(addDays(day, -1), '09:01')), ['Form: Tomorrow']);
  assert.deepEqual(titles(at(day, '09:00')), ['Form: Today']);
  assert.deepEqual(titles(at(day, '13:00')), []);                                                 // not the general hour before
  assert.deepEqual(titles(at(day, '13:30')), ['Exam: 14:00 · in 30 min']);
  const w = web(() => createItem(s, { title: 'Weekly', schedule: { kind: 'event', at_date: addDays(day, 1), at_time: '10:00' }, recurrence: { unit: 'week' }, alerts: [60, 10] }));
  web(() => setOccurrence(s, w, addDays(day, 1), { date: addDays(day, 2), time: '12:00' }));
  assert.deepEqual(titles(at(addDays(day, 1), '09:30')), []);
  assert.deepEqual(titles(at(addDays(day, 2), '11:55')), ['Weekly: 12:00 · in 5 min']);             // two came due: only the latest
  send(at(addDays(day, 2), '11:55')); assert.deepEqual(titles(at(addDays(day, 2), '11:56')), []);
});

test('no summary when there is nothing to say, or hours too late', () => {
  const s = new Store(':memory:'), d = new Domain(s), t = today(), web = f => s.tx('web', f);
  assert.deepEqual(dueAlerts(s, d, new Date(`${t}T08:00:00Z`)), []);
  const a = web(() => createItem(s, { title: 'Form', schedule: { kind: 'aim', at_date: addDays(t, 40) } }));
  const org = Number(web(() => s.run("INSERT INTO contacts(kind, name) VALUES ('org', 'Office')").lastInsertRowid));
  web(() => setWait(s, a, { contact_id: org, follow_up_on: t }));
  assert.match(dueAlerts(s, d, new Date(`${t}T09:00:00Z`))[0].message.body, /1 to follow up/);
  assert.deepEqual(dueAlerts(s, d, new Date(`${t}T12:00:00Z`)), []);
});

test('the summary names every item of the day, with alerts of its own or none, and stays small enough to send', () => {
  const fill = (n, title) => {
    const s = new Store(':memory:'), d = new Domain(s), t = today();
    for (let i = 0; i < n; i++) s.tx('web', () => createItem(s, { title: `${title} ${i}`, schedule: { kind: 'due', at_date: addDays(t, i % 2) }, alerts: [undefined, [], [900]][i % 3] }));
    return digest(d);
  };
  const few = fill(16, 'Form'); assert.equal(few.title, 'Today: 8 items');
  for (let i = 0; i < 16; i++) assert.match(few.body, new RegExp(`Form ${i}\\b`));
  const many = fill(120, 'ü'.repeat(150)); assert.match(many.body, /and \d+ more/); assert.ok(Buffer.byteLength(JSON.stringify(many)) < 3500);
});

test('days before keep the time on the clock when summer time begins in between', () => {
  const code = `
    import { Store } from './src/db.js'; import { Domain } from './src/domain.js'; import { createItem } from './src/writes.js'; import { dueAlerts, savePushSettings } from './src/push.js';
    import { zonedInstant, addDays } from './src/dates.js';
    const s = new Store(':memory:'), d = new Domain(s); savePushSettings(s, { digest_time: '' });
    s.tx('web', () => createItem(s, { title: 'Exam', schedule: { kind: 'event', at_date: '2099-03-30', at_time: '14:00' }, alerts: [2880, 960] }));   // the clocks change on 29 March 2099
    s.tx('web', () => createItem(s, { title: 'Form', schedule: { kind: 'due', at_date: '2099-03-30' }, alerts: [2340] }));
    const at = (day, time) => dueAlerts(s, d, new Date(zonedInstant(day, time, 'Europe/Berlin'))).map(a => a.message.title);
    console.log(JSON.stringify([at('2099-03-28', '08:59'), at('2099-03-28', '09:00'), at('2099-03-28', '13:59'), at('2099-03-28', '14:00'), at('2099-03-29', '21:59'), at('2099-03-29', '22:00')]));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, HOME_TZ: 'Europe/Berlin' }, cwd: new URL('..', import.meta.url), stdio: ['ignore', 'pipe', 'ignore'] });
  assert.deepEqual(JSON.parse(out), [[], ['Form'], [], ['Exam'], [], ['Exam']]);
});
