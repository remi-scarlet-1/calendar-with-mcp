// JSON API for the web UI (actor = 'web'). Put it behind your login in production.
import { DbError, plainError } from './db.js';
import { today } from './dates.js';
import { config } from './config.js';
import { listTokens, createToken, revokeToken } from './tokens.js';
import { pushState, savePushSettings, addDevice, removeDevice, push } from './push.js';
import { createItem, updateItem, setChain, renameChain, setOccurrence, splitSeries, orderTodos, setWait, endWait, saveTag, orderTags, sameContact } from './writes.js';

const blank = v => (v === '' || v === undefined ? null : v);

export function apiRoutes(store, domain) {
  const routes = [];
  const on = (method, pattern, fn) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), fn });

  const version = () => `${today()} ${store.maxSeq()} ${store.get('SELECT count(*) AS n FROM reviewed').n}`;
  on('GET', '/api/state', () => ({
    today: today(),
    home_tz: config.tz,
    max_seq: store.maxSeq(),
    version: version(),
    tags: store.all('SELECT * FROM tags ORDER BY position, label'),
    contacts: store.all('SELECT * FROM contacts ORDER BY name'),
    glossary: store.all('SELECT * FROM glossary ORDER BY term'),
    items: domain.items().map(i => ({ ...i, day: domain.dayOf(i) })),
    item_tags: store.all('SELECT item_id, tag FROM item_tags'),
    chains: store.all('SELECT * FROM chains'),
    occurrences: store.all('SELECT * FROM occurrences'),
    alerts: { devices: store.get('SELECT count(*) AS n FROM push_devices').n, ...store.get('SELECT lead_min, digest_time FROM push_settings') ?? { lead_min: 60, digest_time: '08:00' } },   // what an item without its own alerts gets
    // (a tag's new name on its items is the tag's change, not theirs)
    pending: store.pendingReviews().filter(c => !c.undone && !(c.tbl === 'item_tags' && c.op === 'update')).map(c => ({ seq: c.seq, save_id: c.save_id, item_id: c.item_id, tbl: c.tbl, row: c.row_key, op: c.op })),
  }));

  // has anything changed? (asked every few seconds while the app is open)
  on('GET', '/api/version', () => ({ version: version() }));

  // MCP tokens for Settings: only on this port (behind your login), never on the MCP port
  on('GET', '/api/tokens', () => ({ tokens: listTokens(store) }));
  on('POST', '/api/tokens', (_, b) => createToken(store, b.name));
  on('POST', '/api/tokens/:id/revoke', ({ id }) => revokeToken(store, { id }));

  // alerts: the devices that get them and when (src/push.js)
  on('GET', '/api/push', () => pushState(store));
  on('POST', '/api/push/settings', (_, b) => savePushSettings(store, b));
  on('POST', '/api/push/devices', (_, b) => addDevice(store, b));
  on('POST', '/api/push/devices/:id/delete', ({ id }) => removeDevice(store, id));
  on('POST', '/api/push/test', async (_, b) => ({ results: await push(store, { title: 'Calendar', body: 'Alerts work on this device.', tag: 'test' }, { id: Number(b.id) || 0, ttl: 300 }) }));

  on('GET', '/api/items/:id', ({ id }) => domain.getItem(Number(id)));

  // steps: later steps, each a title or { title, kind }, which need no date yet (they are about the same thing: same tags)
  on('POST', '/api/items', (_, b) => domain.getItem(store.tx('web', () => {
    const id = createItem(store, b); let after = id;
    for (const { title, kind } of (b.steps ?? []).map(s => ({ kind: s.kind ?? 'aim', title: String(s.title ?? s).trim().replace(/^[-*•]\s+/, '') })).filter(s => s.title)) after = createItem(store, { title, type: 'commitment', tags: b.tags, schedule: { kind }, chain: { with_id: id, after_id: after } });
    return id;
  })));

  on('PATCH', '/api/items/:id', ({ id }, b) => {
    // seen: the texts as they were on screen. If an agent wrote another one meanwhile, nothing is saved and the app asks which to keep.
    const now = store.get('SELECT title, summary, notes FROM items WHERE id = ?', Number(id)) ?? {};
    const theirs = Object.fromEntries(Object.entries(b.seen ?? {}).filter(([k, v]) => k in now && (now[k] ?? '') !== (v ?? '') && (now[k] ?? '') !== (b[k] ?? '')).map(([k]) => [k, now[k] ?? '']));
    if (Object.keys(theirs).length) throw new DbError('An agent changed the same text meanwhile.', { theirs });
    // the same for its day and times: what was typed belongs to the ones that were on screen
    const when = b.seen?.schedule && store.get('SELECT at_date, at_time, end_date, end_time, certainty FROM schedules WHERE item_id = ?', Number(id));
    if (when && Object.entries(b.seen.schedule).some(([k, v]) => k in when && (when[k] ?? '') !== (v ?? ''))) throw new DbError(`Not saved: its date was changed elsewhere meanwhile, to ${[when.at_date, when.at_time].filter(Boolean).join(' ') || 'none yet'}. What you typed is still here: save again to use it instead.`, { stale: true });
    if (b.seen?.type && b.type && store.get('SELECT type FROM items WHERE id = ?', Number(id))?.type !== b.seen.type) { const s = store.get('SELECT at_date, at_time FROM schedules WHERE item_id = ?', Number(id)); throw new DbError(s ? `Not saved: it was put on the Schedule elsewhere meanwhile, on ${[s.at_date, s.at_time].filter(Boolean).join(' ')}. Save again to use the date typed here.` : 'Not saved: it was made a to-do elsewhere meanwhile.', { stale: true }); }
    store.tx('web', () => updateItem(store, Number(id), b));
    return { ...domain.getItem(Number(id)), save: store.lastSave };
  });
  // Undo one's own last action right after it (saves: the x-save of its answers)
  on('POST', '/api/undo', (_, b) => ({ ok: true, what: store.undo(b.saves) }));

  // Delete for good, after the app's two confirmations. title: the one the user was shown (nothing else gets deleted).
  on('POST', '/api/items/:id/delete', ({ id }, b) => { store.tx('web', () => store.deleteItem(id, b.title)); return { ok: true }; });

  // One date of a repeating item: its state, and the day and time this one moves to (date null: back).
  on('POST', '/api/occurrences', (_, b) => {
    store.tx('web', () => { for (const d of [].concat(b.on_date)) setOccurrence(store, Number(b.item_id), d, b); });   // several dates at once: a state for all of them
    return { ok: true, save: store.lastSave };
  });
  // From a day on, the series goes on as a new item with another date or rhythm.
  on('POST', '/api/items/:id/split', ({ id }, b) => domain.getItem(store.tx('web', () => splitSeries(store, Number(id), b))));

  // Start or change the item's wait. new_contact {name, kind} creates the contact in the same step.
  on('POST', '/api/waits', (_, b) => {
    const id = Number(b.item_id);
    if (b.wait_id != null && !store.get('SELECT 1 AS x FROM waits WHERE id = ? AND ended_on IS NULL', Number(b.wait_id))) throw new DbError('Not saved: that wait was ended elsewhere meanwhile (they answered).', { stale: true });
    store.tx('web', () => {
      let contact = b.contact_id != null && b.contact_id !== '' ? Number(b.contact_id) : undefined;
      if (b.new_contact?.name?.trim()) {
        const name = b.new_contact.name.trim();
        const ex = sameContact(store, name);
        contact = ex ? ex.id : Number(store.run('INSERT INTO contacts(kind, name) VALUES (?, ?)', b.new_contact.kind === 'person' ? 'person' : 'org', name).lastInsertRowid);
      }
      setWait(store, id, { contact_id: contact, follow_up_on: b.follow_up_on, since: b.since, note: b.note });
    });
    return { ...domain.getItem(id), save: store.lastSave };
  });
  on('POST', '/api/waits/end', (_, b) => {
    store.tx('web', () => endWait(store, Number(b.item_id), b.ended_on));
    return { ...domain.getItem(Number(b.item_id)), save: store.lastSave };
  });

  // Chains: put an item into one (with_id: the chain of that item, a new one if it has none; chain_id), or take it out
  on('POST', '/api/chains', (_, b) => {
    store.tx('web', () => setChain(store, b.item_id, { with_id: b.with_id, chain_id: b.chain_id, after_id: b.after_id, leave: !!b.leave }));
    return domain.getItem(Number(b.item_id));
  });
  // and back on: what was dropped from that step on is open again, in one save
  on('POST', '/api/chains/:id/reopen', ({ id }, b) => {
    store.tx('web', () => { for (const { item_id } of store.all("SELECT item_id FROM schedules JOIN items ON id = item_id WHERE chain_id = ? AND state = 'dropped' AND chain_pos >= coalesce((SELECT chain_pos FROM schedules WHERE item_id = ?), 0)", Number(id), blank(b.from) ?? null)) updateItem(store, item_id, { state: 'open' }); });
    return { ok: true, save: store.lastSave };
  });
  // the process is off: everything still open in the chain (from: from that step on) is dropped, in one save
  on('POST', '/api/chains/:id/drop', ({ id }, b) => {
    store.tx('web', () => { for (const { item_id } of store.all("SELECT item_id FROM schedules JOIN items ON id = item_id WHERE chain_id = ? AND state = 'open' AND chain_pos >= coalesce((SELECT chain_pos FROM schedules WHERE item_id = ?), 0)", Number(id), blank(b.from) ?? null)) updateItem(store, item_id, { state: 'dropped' }); });
    return { ok: true, save: store.lastSave };
  });
  on('POST', '/api/chains/:id', ({ id }, b) => { store.tx('web', () => renameChain(store, Number(id), b.name)); return { ok: true }; });

  // Tags: the label is the tag (renaming carries through); order only by dragging (server numbers it).
  on('POST', '/api/tags/order', (_, b) => { store.tx('web', () => orderTags(store, b.labels)); return { ok: true }; });

  // Generic upsert/delete for the small reference tables.
  const REF = { tags: 'label', contacts: 'id', glossary: 'term' };
  const IN_USE = { tags: 'This tag is still in use (on items or glossary terms): archive it instead.', contacts: 'This contact is still in use (waits, or people in this organisation), so it stays.', glossary: 'This term is still in use.' };
  const REF_COLS = { contacts: ['kind', 'name', 'summary', 'org_id'], glossary: ['term', 'meaning', 'tag'] };
  on('POST', '/api/ref/:table', ({ table }, b) => {
    if (!Object.hasOwn(REF, table)) throw new DbError('unknown table');
    const pk = REF[table], cols = REF_COLS[table];
    // key: the row's key after the write (a new contact's id, a renamed tag's label), so the app can show it
    const key = store.tx('web', () => {
      if (b.delete) {
        try { store.run(`DELETE FROM ${table} WHERE ${pk} = ?`, b.original ?? b[pk]); }
        catch (e) { if (/FOREIGN KEY/i.test(e.message)) throw new DbError(IN_USE[table]); throw e; }
        if (table === 'tags') orderTags(store, []);
        return null;
      }
      if (table === 'tags') return saveTag(store, { ...b, original: b.original || undefined, archived: b.archived === undefined ? undefined : Number(b.archived) });
      if (table === 'glossary' && blank(b.tag) != null) b.tag = store.get('SELECT label FROM tags WHERE label = ?', b.tag)?.label ?? b.tag;
      if (table === 'contacts') { const ex = sameContact(store, b.name); if (ex && String(ex.id) !== String(b.original)) throw new DbError(`there is already a contact “${ex.name}”: if this is someone else, add what tells them apart`); }
      const vals = cols.map(c => (c === 'org_id' ? (blank(b[c]) == null ? null : Number(b[c])) : blank(b[c])));
      if (b.original && store.get(`SELECT 1 AS x FROM ${table} WHERE ${pk} = ?`, b.original)) {
        store.run(`UPDATE ${table} SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE ${pk} = ?`, ...vals, b.original);
        return table === 'contacts' ? Number(b.original) : vals[0];
      }
      const r = store.run(`INSERT INTO ${table}(${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...vals);
      return table === 'contacts' ? Number(r.lastInsertRowid) : vals[0];
    });
    return { ok: true, key };
  });
  // a contact for the details pane: who is waited on, earlier waits, members of an organisation
  on('GET', '/api/contacts/:id', ({ id }) => domain.getContact(Number(id)));


  // ── review of agent writes: what they amount to, one change per row touched ──
  on('GET', '/api/reviews', () => { const map = domain.itemMap(); return { changes: store.pendingNet().map(c => ({ ...domain.condense(c, map), before: c.before, after: c.after })) }; });
  // Accept: one save (Review tab) or the pending saves of one item (its details pane); drafts in them are accepted
  on('POST', '/api/reviews/ok', (_, b) => b.item_id != null ? store.acceptItem(b.item_id) : { accepted_saves: store.markReviewed(b.save_id) });
  on('POST', '/api/reviews/revert', (_, b) => (b.save_id != null ? store.revertSave(b.save_id) : store.revert(b.seqs ?? [], b.drafts, b.only)));
  // a draft straight from its details pane
  on('POST', '/api/drafts/accept', (_, b) => store.acceptItem(b.id));
  on('POST', '/api/drafts/reject', (_, b) => { store.tx('web', () => store.rejectDraft(b.id), { revert: true }); return { ok: true }; });

  on('GET', '/api/changes', (_, __, q) => domain.changes({ since_seq: Number(q.get('since') ?? 0), before: q.get('before') ? Number(q.get('before')) : undefined, actor: q.get('actor') || undefined, item_id: q.get('item') ? Number(q.get('item')) : undefined, limit: Number(q.get('limit') ?? 300) }));
  on('GET', '/api/agenda', (_, __, q) => domain.agenda({ from: q.get('from') || undefined, to: q.get('to') || undefined, include_closed: true, steps: true }));
  on('GET', '/api/todos', () => domain.todos({}));
  on('POST', '/api/todos/order', (_, b) => { store.tx('web', () => orderTodos(store, b.ids)); return { ok: true }; });
  on('GET', '/api/search', (_, __, q) => domain.search(q.get('q') ?? '', { include_closed: q.get('closed') === '1', limit: 30 }));

  return async (req, res, url, body) => {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      const before = store.undoable;
      try {
        const out = await r.fn(m.groups ?? {}, body, url.searchParams);
        return send(res, 200, out, store.undoable === before ? {} : { 'x-save': String(store.undoable) });   // what Undo takes back
      }
      catch (e) {
        if (e instanceof DbError || e.code === 'ERR_SQLITE_ERROR') return send(res, 400, { error: plainError(e), theirs: e.theirs, stale: e.stale });
        throw e;
      }
    }
    send(res, 404, { error: 'not found' });
  };
}

export function send(res, code, obj, headers = {}) {
  const s = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(s);
}
