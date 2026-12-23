// Fills a running, empty Calendar with made-up demo data through its own APIs (for screenshots and trying it out).
// Start a throwaway server first, never on your real data:
//   DATA_DIR=/tmp/calendar-demo npm start      then      node scripts/demo-data.js [http://127.0.0.1:3000] [http://127.0.0.1:3001]
const [app = 'http://127.0.0.1:3000', mcp = 'http://127.0.0.1:3001'] = process.argv.slice(2);

async function api(method, path, body) {
  const r = await fetch(app + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${j.error}`);
  return j;
}
const post = (path, body) => api('POST', path, body);
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

if ((await api('GET', '/api/state')).items.length) throw new Error('this calendar is not empty: use a fresh DATA_DIR');

const TAGS = [['Home', 'Flat, lease and household', '#2dd4bf'], ['Car', 'The car and driving', '#facc15'], ['Health', 'Doctors and appointments', '#f87171'],
  ['Taxes', 'Tax returns and payments', '#a78bfa'], ['Work', 'Job and conferences', '#0ea5e9'], ['Travel', 'Trips and documents', '#fb923c']];
for (const [label, summary, color] of TAGS) await post('/api/ref/tags', { label, summary, color });
const landlord = (await post('/api/ref/contacts', { kind: 'org', name: 'Riverside Properties', summary: 'Landlord' })).key;
const office = (await post('/api/ref/contacts', { kind: 'org', name: 'Passport office', summary: 'Issues passports' })).key;
await post('/api/ref/glossary', { term: 'MOT', meaning: 'Annual vehicle inspection', tag: 'Car' });

const item = async (title, summary, tags, schedule, extra = {}) =>
  (await post('/api/items', { title, summary, tags, type: schedule ? 'commitment' : 'todo', schedule, ...extra })).id;
const done = id => api('PATCH', `/api/items/${id}`, { state: 'done' });
const chain = (id, withId) => post('/api/chains', { item_id: id, with_id: withId });

// passport renewal: a chain with finished and open steps, waiting on the office
const p1 = await item('Book passport appointment', 'Online booking for the renewal', ['Travel'], { kind: 'due', at_date: day(-20) });
const p2 = await item('Passport renewal appointment', 'Bring photos and the old passport', ['Travel'], { kind: 'event', at_date: day(-6), at_time: '09:30' });
const p3 = await item('New passport ready', 'Pick-up notice expected', ['Travel'], { kind: 'result', at_date: day(9) });
await chain(p2, p1); await chain(p3, p2); await done(p1); await done(p2);
await post('/api/waits', { item_id: p3, contact_id: office, follow_up_on: day(12), note: 'pick-up notice' });

// lease renewal: a second chain
const l1 = await item('Lease renewal offer', 'Landlord sends the new terms', ['Home'], { kind: 'result', at_date: day(-3) });
const l2 = await item('Sign lease renewal', 'Return the signed contract', ['Home'], { kind: 'due', at_date: day(4) });
const l3 = await item('Move-out notice deadline', 'Last day to give notice if not renewing', ['Home'], { kind: 'due', at_date: day(25) });
await chain(l2, l1); await chain(l3, l2); await done(l1);
await post('/api/waits', { item_id: l2, contact_id: landlord, follow_up_on: day(2), note: 'final contract' });

// a process whose later steps have no date yet, with a deadline at its end
const step = (title, kind, tags) => post('/api/items', { title, type: 'commitment', tags, schedule: { kind }, chain: { with_id: x1 } });
const x1 = await item('Text the tax office', 'Ask for the registration form', ['Taxes'], { kind: 'aim', at_date: day(2) });
await step('Answer from the tax office', 'result', ['Taxes']); await step('Book the tax advisor', 'aim', ['Taxes']);
await chain(await item('Tax return', 'This year\'s return', ['Taxes'], { kind: 'due', at_date: day(60) }), x1);

// one-offs and a repeat
await item('Finish the portfolio page', 'Before the conference', ['Work'], { kind: 'aim', at_date: day(8) });
await item('Dentist check-up', 'Six-monthly check-up', ['Health'], { kind: 'event', at_date: day(1), at_time: '15:00' }, { recurrence: { unit: 'month', every: 6 } });
await item('Car inspection', 'MOT at the garage on Elm Street', ['Car'], { kind: 'event', at_date: day(11), at_time: '08:00' });
await item('Quarterly tax payment', 'Estimated tax for the quarter', ['Taxes'], { kind: 'due', at_date: day(16) });
await item('Conference in Lisbon', 'Speaking on the second day', ['Work', 'Travel'], { kind: 'event', at_date: day(30), end_date: day(32) });
await item('Tax return filed', 'Last year\'s return', ['Taxes'], { kind: 'due', at_date: day(-30) }).then(done);

// to-dos
for (const [t, s, tags] of [['Renew car insurance', 'Compare two quotes first', ['Car']], ['Collect receipts for the tax return', 'Medical and work expenses', ['Taxes']],
  ['Book flights to Lisbon', 'Arrive the day before', ['Travel', 'Work']], ['Fix the bike brakes', 'Front brake squeaks', []],
  ['Call grandma', 'Her birthday is soon', []], ['Replace smoke alarm batteries', 'Kitchen and hallway', ['Home']],
  ['Back up the laptop', 'Photos and documents to the external drive', []], ['Plan the summer holiday', 'Two weeks in July', ['Travel']],
  ['Ask about a standing desk', 'Check the office budget', ['Work']], ['Return library books', 'Three books, due at the end of the month', []]]) await item(t, s, tags);
for (const [t, s, tags] of [['Order new contact lenses', 'Same prescription', ['Health']], ['Cancel old phone plan', 'After the number moved', ['Home']],
  ['Get winter tyres fitted', 'Booked at the garage', ['Car']], ['Send the conference abstract', 'Submitted on time', ['Work']]])
  await item(t, s, tags).then(done);

// an agent's draft, through MCP with a token, waiting for review
const { token } = await post('/api/tokens', { name: 'Demo agent' });
const rpc = async (id, method, params) => {
  const r = await fetch(mcp + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  return r.json();
};
await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'demo', version: '1' } });
const seq = JSON.parse((await rpc(2, 'tools/call', { name: 'overview', arguments: {} })).result.content[0].text).max_seq;
await rpc(3, 'tools/call', { name: 'create_item', arguments: { title: 'Eye exam', summary: 'Booked by phone, as mentioned in chat', type: 'commitment', tags: ['Health'],
  schedule: { kind: 'event', at_date: day(6), at_time: '11:15' }, based_on_seq: seq } });
const insurance = (await api('GET', '/api/state')).items.find(i => i.title === 'Renew car insurance').id;
await api('PATCH', `/api/items/${insurance}`, { notes: 'Current policy ends next month. Quotes so far: two, both a little cheaper than now.' });
await api('PATCH', `/api/items/${l2}`, { notes: 'New rent from February. Landlord agreed to fix the balcony door before signing.' });
console.log('demo data added');
