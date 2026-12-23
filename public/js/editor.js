// Item editor in the details pane: one item (id) or a blank new-item form (null).
import { TAG_COLORS } from './refs.js';
import { $, h, isDesktop, addDays, days, inZone, reachLinks } from './util.js';
import { KIND, kindIcon, ST_LABEL, stIcon, tagDot, frow as row, segRadio as seg, sortable, grip, growField, growAll, listScroller, offsetIn, shownState, endedFor } from './ui.js';
import { S, CLOSED, api, load, toast, short, joinUndo } from './core.js';
import { pane, markSel } from './pane.js';
import { openWaitDialog } from './wait.js';
import { dateField, setDate } from './datefield.js';
import { alertPicker, wireAlerts } from './item-alerts.js';
import { linesHtml, historyCard, agentNotice } from './history.js';
import { chainLabel } from './chains.js';
import { thenNext } from './steps.js';
import { thenRow, wireThen, thenSteps } from './then.js';
import { ask, openDialog } from './dialog.js';
import { nFilters } from './filters.js';

// time zones: the home zone and UTC first, then every zone the browser knows
const tzShort = tz => tz.split('/').pop().replaceAll('_', ' ');
const tzList = () => `<datalist id="tz-list">${[...new Set([S.data.home_tz, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])].map(z => `<option value="${h(z)}">`).join('')}</datalist>`;
// what is typed for a zone: its IANA name in any case, or just the city ("toronto" -> America/Toronto)
const zoneOf = text => {   // (or how the city begins)
  const q = text.trim().toLowerCase().replaceAll(' ', '_'), all = [S.data.home_tz, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])]; return all.find(z => z.toLowerCase() === q) ?? all.find(z => z.toLowerCase().endsWith('/' + q)) ?? all.find(z => q.length > 2 && z.toLowerCase().split('/').pop().startsWith(q)) ?? text.trim(); };
// the day at home of a day (and time) of this schedule
const homeDay = (s, date, time) => ((time ?? s.at_time) && s.tz !== S.data.home_tz ? inZone(date, time ?? s.at_time, s.tz, S.data.home_tz)?.date : null) ?? date;
let moved = false;                                                   // the dates of the series were changed elsewhere while its form was open
let shown = null, added = null;                                     // the item drawn last; the step added last below it

// ── what was edited and not saved yet: compared with the form as it was drawn (base), field by field. Saving sends only
// that, so it never takes back what an agent changed meanwhile; drawing the item again (after a step, a wait, an agent's
// write) keeps it. ──
const TEXTS = ['title', 'summary', 'notes'];
let base = null;                                                   // { id, on, vals: { name: [values] }, seen: { title, summary, notes: the text an edit started from } }
const formVals = () => {
  const ed = $('#ed'), fd = new FormData(ed), out = { type: [ed.dataset.type] };
  for (const { name } of ed.elements) if (name && name !== 'type') out[name] = fd.getAll(name);
  return out;
};
const edited = () => { if (!base) return {}; const now = formVals(); return Object.fromEntries(Object.entries(now).filter(([k, v]) => String(v) !== String(base.vals[k] ?? []))); };
const tagEdits = now => ({ add_tags: now.filter(t => !base.vals.tag?.includes(t)), remove_tags: (base.vals.tag ?? []).filter(t => !now.includes(t)) });
function putBack({ type, tag, ...rest }, tags) {
  const ed = $('#ed');
  if (type) ed.dataset.type = type[0];
  if (tag) for (const b of ed.querySelectorAll('[name=tag]')) { if (tags.add_tags.includes(b.value)) b.checked = true; if (tags.remove_tags.includes(b.value)) b.checked = false; }
  for (const [name, vals] of Object.entries(rest)) for (const f of ed.querySelectorAll(`[name="${name}"]`)) {
    if (f.type === 'radio') f.checked = vals.includes(f.value); else if (f.type === 'date') setDate(f, vals[0]); else f.value = vals[0] ?? '';
  }
}

// What is typed and not saved yet outlives a reload (a phone closes an app in the background as it likes): kept on this
// device until it is saved or discarded, and put back when the app opens again.
let draft = null;
const dropDraft = () => { localStorage.removeItem('draft'); };
function keepDraft(id, on) {
  if (draft) return;                                                 // one is still to be put back
  const vals = edited(), step = $('#steptitle')?.value.trim(), then = id == null ? thenSteps($('#pane-body .then')) : [];
  delete vals.step;
  if (!Object.keys(vals).length && !step && !then.length) return dropDraft();
  localStorage.draft = JSON.stringify({ id, on, vals, tags: vals.tag && tagEdits(vals.tag), seen: Object.fromEntries(TEXTS.filter(k => k in vals).map(k => [k, base.seen[k]])), step, then });
}
export function restoreDraft() {
  try { draft = JSON.parse(localStorage.draft ?? 'null'); } catch { draft = null; }
  if (draft && draft.id != null && !S.itemMap[draft.id]) { draft = null; dropDraft(); }
  if (!draft) return;
  if (draft.id == null) pane.create(); else pane.set({ sel: draft.id, on: draft.on ?? null });
}

const openFolds = new Set(['chain']);                              // which folded sections (chain, changes) are open

export async function renderItem(id) {
  const d = id ? await api(`/api/items/${encodeURIComponent(id)}`) : null;
  if (id ? String(id) !== pane.sel : !pane.isNew(pane.sel)) return;   // a newer selection won while this one loaded
  const f = d?.fields ?? { state: 'open', type: S.tab === 'todos' ? 'todo' : 'commitment' };
  const s = d?.schedule, r = d?.recurrence;
  const ownTags = d ? d.tags : [...S.tags];
  const pend = S.pendingBy[id] ?? [];
  // the agent's unreviewed changes on this item, spelled out in the notice (field: old → new)
  const pendLines = linesHtml(d?.pending_changes ?? []);
  const w = d?.waiting;
  pane.title = d ? { id: d.id, text: d.title } : { text: 'New item' };
  const body = $('#pane-body'), same = id != null && shown === String(id) && $('#ed')?.dataset.item === String(id), keep = same ? body.scrollTop : 0;
  if (!same) { added = null; madeTags = 0; }
  shown = id == null ? null : String(id);
  // a series is opened at one of its dates: the one clicked, else the next open one, else the last one marked
  const marks = r ? S.data.occurrences.filter(o => String(o.item_id) === String(id)) : [];
  const over = CLOSED.includes(f.state), listed = r && pane.on && (!over || pane.on < S.data.today || marks.some(o => o.on_date === pane.on)) ? pane.on : null;
  const on = r ? listed ?? (over ? r.last_date : null) ?? r.next_open_dates[0]?.on_date ?? marks.at(-1)?.on_date ?? s.at_date : null, occ = marks.find(o => o.on_date === on);
  if (r) { pane.on = on; pane.date = homeDay(s, occ?.moved_date ?? on, occ?.moved_time); } else pane.date = null;                                          // only a series has several: any other shows its own (none for a later step)
  const old = same && base?.id === String(id) && (base.on === on || moved) && $('#ed') ? edited() : {}, oldTags = old.tag && tagEdits(old.tag), oldSeen = base?.seen;
  if (moved) { moved = false; for (const k of ['occ_state', 'occ_date', 'occ_time']) delete old[k]; }
  // what is being typed: a next step not added yet, and where the cursor is
  const step = same ? $('#steptitle')?.value : '', at = same && document.activeElement?.closest?.('#pane-body') ? document.activeElement : null, focus = at && (at.id ? '#' + at.id : at.name && at.type !== 'radio' ? `#ed [name="${at.name}"]` : at.matches('.date-text') ? `#ed .datefield:has([name="${at.nextElementSibling.name}"]) .date-text` : null), caret = at && 'selectionStart' in at ? [at.selectionStart, at.selectionEnd] : null;
  const kindOpts = Object.entries(KIND).map(([k, [label]]) => [k, label, kindIcon(k, true)]);
  const stOpts = ['open', 'done', 'dropped'].map(v => [v, ST_LABEL[v], `<span class="st-${v} sticon">${stIcon(v)}</span>`]);
  const late = d && !r && f.state === 'open' && !w && s?.home_time && (s.home_time.end_date ?? s.home_time.date) < S.data.today;
  const reach = w && reachLinks(S.data.contacts.find(c => c.id === w.on.id)?.summary);
  const fu = w && (w.follow_up_due ? `<b class="fu-due">follow up ${short(w.follow_up_on, true)}</b>` : `follow up ${short(w.follow_up_on, true)}`);
  body.innerHTML = `
    ${d?.draft ? `<div class="notice"><span>Draft added by an agent, not yet accepted.</span><span class="acts"><button class="btn good" data-dacc>Accept</button><button class="btn bad" data-drej>Reject (delete)</button></span></div>`
      : pend.length ? agentNotice(pendLines) : ''}
    <form id="ed" class="ed" data-item="${h(id ?? '')}" data-type="${h(f.type)}" autocomplete="off">
      <section class="card ed-head">
        ${row('Title', growField('title', f.title, { cls: 'ed-title', attrs: 'required placeholder="What it is"' }))}
        ${row('Summary', growField('summary', f.summary, { cls: 'ed-summary', attrs: 'maxlength="200" placeholder="One line"' }))}
        ${row('List', !d ? `${seg('type', f.type, [['commitment', 'Schedule'], ['todo', 'Todo']])}<span class="sub only-commitment">has a date</span><span class="sub only-todo">no date, in your own order</span>`
          : f.type === 'todo' ? `<span class="sub only-todo">To-do · no date</span><span class="sub only-commitment">Scheduled, once you save</span>
             <span class="acts"><button type="button" class="btn btn-sm only-todo" data-convert="commitment" title="Move it to your Schedule">Give it a date…</button><button type="button" class="btn btn-sm only-commitment" data-convert="todo">Keep as to-do</button></span>`
          : r ? '<span class="sub">Scheduled, repeats</span>'
          : `<span class="sub only-commitment">Scheduled</span><span class="sub only-todo">To-do, once you save: its date${d.chain ? ' and its place in the chain go' : ' goes'}</span>
             <span class="acts"><button type="button" class="btn btn-sm only-commitment" data-convert="todo" title="Take its date away and put it on your to-do list">Make it a to-do</button><button type="button" class="btn btn-sm only-todo" data-convert="commitment">Keep it scheduled</button></span>`)}
        ${r ? row('This date', `<b class="occ-day">${short(on, true)}</b>${seg('occ_state', occ?.state ?? f.state, stOpts)}`) + row('Moved to', `${dateField('occ_date', occ?.moved_date ?? '')}<input type="time" name="occ_time" value="${h(occ?.moved_time ?? (occ?.moved_date ? s.at_time : ''))}" title="Another time that day (empty: the usual time)">
             ${occ?.moved_date ? '<button type="button" class="btn btn-sm" data-unmove>Move back</button>' : ''}`)
          : row('Status', `${seg('state', f.state, stOpts)}${late ? '<span class="sub fu-due">its day has passed</span>' : ''}`)}
        ${!d ? row('Waiting', '<span class="sub">Is the ball with someone else already?</span><span class="acts"><button type="button" class="btn btn-sm" data-createwait>Create and wait on…</button></span>') : ''}
        ${d && f.state === 'open' ? row('Waiting', w
          ? `<span class="wait-line">On <b>${h(w.on.name)}</b> since ${short(w.since, true)} (${w.days} d) · ${fu}${w.note ? ` · ${h(w.note)}` : ''}${reach ? ` · ${reach}` : ''}</span>
             <span class="acts"><button type="button" class="btn btn-sm" data-waitedit>Change</button><button type="button" class="btn btn-sm" data-waitend>They answered</button></span>`
          : '<span class="sub">Not waiting on anyone</span><span class="acts"><button type="button" class="btn btn-sm" data-waitedit>Wait on someone…</button></span>') : ''}
      </section>

      <div class="only-commitment">
        <h4 class="sec">${r ? 'Series <span class="sub">what is set here is for all its dates</span>' : 'Date'}</h4>
        <section class="card when-card">
          ${row('Type', `${seg('kind', s?.kind ?? (d ? 'aim' : 'due'), kindOpts)}<span class="sub only-aim">you set this date yourself</span>`)}
          ${s && !s.at_date && f.state === 'open' ? row('', `<span class="sub">${d.needs_date ? 'Its turn has come: set a date, or say who you are waiting on.' : w ? 'No date of its own: it is on the Schedule on the day to follow up.' : 'No date yet. It comes up once the steps before it are done or dropped.'}</span>`) : ''}
          ${row('<span class="start-label">Starts</span>', `${dateField('at_date', s?.at_date)}<input type="time" name="at_time" value="${h(s?.at_time)}">${r ? '' : `<span class="quick">${[[0, 'Today'], [1, 'Tomorrow'], [7, '+1 w']].map(([n, l]) => `<button type="button" class="chip" data-quick="${n}">${l}</button>`).join('')}</span>`}`)}
          ${row('Ends', `${dateField('end_date', s?.end_date)}<input type="time" name="end_time" value="${h(s?.end_time)}">`)}
          ${row('Day', `${seg('certainty', s?.certainty ?? 'fixed', [['fixed', 'Fixed'], ['window', 'Within a range']])}<span class="sub only-window">one day between Starts and Ends, not known yet</span>
            <span class="inl"><span class="flabel">Time zone</span><input name="tz" class="tz" list="tz-list" required autocomplete="off" title="The zone the source states the time in (IANA name)" value="${h(s?.tz ?? S.data.home_tz)}">${tzList()}</span><span class="sub tz-home"></span>`)}
          ${row('Repeats', `<span class="rep-every">every <input name="every" type="number" min="1" value="${h(r?.every ?? 1)}"></span><select name="unit">${[['', 'Never'], ['day', 'day(s)'], ['weekday', 'Monday to Friday'], ['week', 'week(s)'], ['month', 'month(s)'], ['year', 'year(s)']].map(([v, l]) => `<option value="${v}" ${v === (r?.unit ?? '') ? 'selected' : ''}>${l}</option>`).join('')}</select><span class="rep-until">until ${dateField('until_date', r?.until_date, 'title="Last date of the series; empty = no end"')}</span><span class="sub rep-end" hidden>in shorter months on the last day</span>`)}
          ${r?.upcoming?.length ? row('Upcoming', `<span class="days">${r.upcoming.map(x => `<button type="button" class="chip${x.on_date === on ? ' here' : ''}${x.state ? ` is-${x.state}` : ''}" data-on="${x.on_date}" data-day="${x.date}" title="${x.state ? `${ST_LABEL[x.state]}. ` : ''}${x.moved ? `Moved from ${short(x.on_date, true)}. ` : ''}Open this date">${short(x.date)}</button>`).join('')}</span>`) : ''}
          ${r ? row('All dates', `${seg('state', f.state, [['open', 'Goes on', stIcon('open')], ['done', 'Finished', stIcon('done')], ['dropped', 'Dropped', stIcon('dropped')]].map(([v, l, i]) => [v, l, `<span class="st-${v} sticon">${i}</span>`]))}`) : ''}
          ${row('Alerts', alertPicker(d?.alerts ?? null), 'alert-row')}
        </section>
      </div>

      ${!d ? `<div class="only-commitment"><h4 class="sec">Then <span class="sub">later steps; no dates needed yet</span></h4>
      <section class="card then">${thenRow()}</section></div>` : ''}

      <h4 class="sec">Tags</h4>
      <div class="tags tag-pick">${S.data.tags.filter(t => !t.archived || ownTags.includes(t.label)).map(t => `<label class="chip"><input type="checkbox" name="tag" value="${h(t.label)}" ${ownTags.includes(t.label) ? 'checked' : ''}>${tagDot(t)}${h(t.label)}</label>`).join('')}<button type="button" class="chip newtag" data-newtag title="Make a new tag and put it on this item">+ New</button></div>

      <h4 class="sec">Notes</h4>
      ${growField('notes', f.notes, { cls: 'card', attrs: 'placeholder="Anything worth knowing about this item"', line: false })}
      <div class="links"></div>

      <div class="ed-foot">${d && !d.draft ? '<button type="button" class="btn bad" data-delete>Delete…</button>' : ''}<span class="err" id="err"></span><button type="button" class="btn" data-discard title="${d ? 'Back to how it was saved' : 'Close without creating it'}">Discard</button><button class="btn btn-primary" type="submit" id="save">${d ? 'Save' : 'Create'}</button></div>
    </form>
    ${d ? `
    ${d.past_waits.length ? `<h4 class="sec">Earlier waits</h4><section class="card list-card">${d.past_waits.map(x => `<div class="lrow"><span class="ldate">${short(x.since)} – ${short(x.ended_on)}</span><span class="ltext">On <b>${h(x.contact)}</b>${x.note ? ` <span class="sub">${h(x.note)}</span>` : ''}</span></div>`).join('')}</section>` : ''}

    <div class="ed-folds">
    ${s ? chainFold(id, d.chain) : ''}

    <details class="fold" data-fold="changes"><summary class="sec">Recent changes <span class="sub">${new Set(d.recent_changes.map(c => c.save)).size}</span></summary>
      ${historyCard(d.recent_changes, String(d.id))}
    </details>
    </div>` : ''}`;

  // folded sections keep their open/closed state across redraws (e.g. after a save)
  body.querySelectorAll('details[data-fold]').forEach(el => {
    el.open = openFolds.has(el.dataset.fold);
    el.addEventListener('toggle', () => openFolds[el.open ? 'add' : 'delete'](el.dataset.fold));
  });
  pane.drawTitle(d ? (s?.home_time?.date ?? null) : null);
  markSel();
  clampTags($('#pane-body .tag-pick'));
  base = { id: id == null ? null : String(id), on, vals: formVals() };
  base.seen = Object.fromEntries(TEXTS.map(k => [k, old[k] && oldSeen ? oldSeen[k] : base.vals[k][0]]));
  putBack(old, oldTags);
  if (step) $('#steptitle').value = step;
  const lost = draft && draft.id === (id == null ? null : String(id)) ? draft : null;
  if (lost) {   // typed before the app was closed or reloaded
    draft = null; putBack(lost.vals, lost.tags ?? { add_tags: [], remove_tags: [] }); Object.assign(base.seen, lost.seen);
    if (lost.then?.length) body.querySelector('.then').innerHTML = lost.then.map(s => thenRow(s.kind, s.title)).join('');
    if (lost.step && $('#steptitle')) $('#steptitle').value = lost.step;
    toast('What you had not saved is back', { undo: false });
  }
  growAll(body);
  body.scrollTop = keep;
  if (!d) $('#ed [name=title]').focus();
  else if (focus && isDesktop()) { const el = $(focus); el?.focus({ preventScroll: true }); if (caret?.[0] != null) try { el?.setSelectionRange(...caret); } catch { /* not a text field */ } }
  wireAlerts($('#ed'), on);
  if (!d) wireThen(body.querySelector('.then'));
  const showErr = err => { $('#err').textContent = err.message; };       // the save bar is always in view
  const done = async msg => { if (msg) toast(msg); await load(); pane.refresh(); };
  body.onclick = async e => {
    const t = e.target;
    try {
      if (t.dataset.open) { e.preventDefault(); return pane.select(t.dataset.open); }
      // accepted is what is on screen: if the agent wrote again meanwhile, show that first
      if (t.dataset.pacc !== undefined || t.dataset.dacc !== undefined) {
        const now = await api(`/api/items/${id}`);
        if (JSON.stringify(now.pending_changes) !== JSON.stringify(d.pending_changes)) { await load(); await renderItem(id); return showErr(new Error('The agent changed it again meanwhile. Look at it, then accept.')); }
      }
      // edits not saved yet belong to what is accepted: save them first
      if ((t.dataset.pacc !== undefined || t.dataset.dacc !== undefined) && Object.keys(edited()).length) { thenAccept = true; $('#ed').requestSubmit($('#save')); return; }
      if (t.dataset.pacc !== undefined) { const r = await api('/api/reviews/ok', { item_id: id }); return done(r.also_items.length ? `Accepted (also the agent's changes on ${r.also_items.map(x => '#' + x).join(', ')}, saved with it)` : 'Accepted'); }
      if (t.dataset.prev !== undefined) { const { kept } = await api('/api/reviews/revert', { seqs: pend }); return done(['Reverted.', ...kept].join(' ')); }
      if (t.dataset.dacc !== undefined) { await api('/api/drafts/accept', { id }); return done('Accepted'); }
      if (t.dataset.drej !== undefined) { const end = await endedFor(S.itemMap[id]); if (!await ask({ title: 'Reject and delete this draft?', html: `<p class="sub">#${id} ${h(d.title)}</p>${end.html}`, yes: 'Reject' })) return; if (end.seqs.length) await api('/api/reviews/revert', { drafts: [id], seqs: end.seqs }); else await api('/api/drafts/reject', { id }); toast('Draft rejected'); pane.deselect({ force: true }); return load(); }
      if (t.dataset.discard !== undefined) { if ($('#steptitle')) $('#steptitle').value = ''; base = null; dropDraft(); return d ? await renderItem(id) : pane.deselect({ force: true }); }
      if (t.dataset.newtag !== undefined) return newTag(t);
      if (t.dataset.quick) { setDate($('#ed [name=at_date]'), addDays(S.data.today, +t.dataset.quick)); $('#ed [name=at_date]').dispatchEvent(new Event('change', { bubbles: true })); return; }
      if (t.dataset.on) return pane.set({ sel: String(id), date: t.dataset.day, on: t.dataset.on });
      if (t.dataset.unmove !== undefined) { await api('/api/occurrences', { item_id: id, on_date: on, date: null }); return done(`Back on ${short(on, true)}`); }
      if (t.dataset.createwait !== undefined) { andWait = true; $('#ed').requestSubmit($('#save')); andWait = false; return; }
      if (t.id === 'chainjoin') {   // that item's chain, if it is in one, takes this item in
        const w = Number($('#chainwith').value); if (!w) return;
        if (S.itemMap[w].chain_id != null) await api('/api/chains', { item_id: d.id, with_id: w }); else await joinChain(w);
        return done();
      }
      if (t.id === 'chainadd') { const w = $('#chainstep').value; if (!w) return; await joinChain(Number(w)); return done(); }
      if (t.dataset.chainleave !== undefined) { await api('/api/chains', { item_id: id, leave: true }); return done('Taken out of the chain'); }
      if (t.dataset.waitedit !== undefined) return openWaitDialog(id);
      if (t.dataset.waitend !== undefined) {   // the answer was what a result stands for: it is there
        const got = d.kind === 'result' && !r;
        await thenNext(() => (got ? api(`/api/items/${id}`, { state: 'done' }, 'PATCH') : api('/api/waits/end', { item_id: id })));
        toast(got ? 'They answered: done' : 'They answered'); return pane.refresh();
      }
      if (t.dataset.convert) { const ed = $('#ed'); ed.dataset.type = t.dataset.convert; ed.dispatchEvent(new Event('input', { bubbles: true })); if (t.dataset.convert === 'commitment') ed.querySelector('.when-card .date-text').focus(); return; }
      if (t.dataset.delete !== undefined) return await deleteItem(d);
      if (t.id === 'stepadd') return await addStep();
    } catch (err) { showErr(err); }
  };
  // the chain's name: saved when you leave the field or press Enter (empty = called after its main tag again)
  const nm = $('#chainname');
  if (nm) {
    const save = async () => { if (nm.value.trim() === (d.chain.name ?? '')) return; try { await api(`/api/chains/${d.chain.id}`, { name: nm.value }); done('Chain renamed'); } catch (err) { showErr(err); } };
    nm.addEventListener('change', save);
    nm.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); nm.blur(); } });
  }
  // a later step typed into the Chain section: no date needed, it comes up when its turn comes
  // (below this item, or below the step added just before, so that a few typed in a row stay in that order)
  const makeStep = async () => {
    const title = $('#steptitle')?.value.trim(); if (!title) return null;
    const kind = body.querySelector('[name=stepkind]:checked').value, after = added ?? undefined;
    const made = await api('/api/items', { title, type: 'commitment', tags: d.tags,   // it is about the same thing
      schedule: { kind }, chain: { with_id: d.id, after_id: after } });
    added = made.id; stepKind = kind; $('#steptitle').value = '';
    return made;
  };
  const addStep = async () => {
    if (!await makeStep()) return $('#steptitle').focus();
    await load(); await renderItem(id);
    toast('Step added'); $('#steptitle').focus({ preventScroll: true });
  };
  // an item that exists already joins this one's chain; a to-do becomes a step without a date
  const joinChain = async w => {
    const from = S.itemMap[w].chain_id;
    if (from != null && !await ask({ title: 'Move it to this chain?', html: `<p class="sub">#${w} ${h(S.itemMap[w].title)}</p><p>It is a step of “${h(chainLabel(from).name)}” and would leave it.</p>`, yes: 'Move it' })) return;
    await (S.itemMap[w].type === 'todo' ? api(`/api/items/${w}`, { type: 'commitment', schedule: { kind: 'aim' }, chain: { with_id: d.id } }, 'PATCH') : api('/api/chains', { item_id: w, with_id: d.id }));
  };
  $('#steptitle')?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addStep().catch(showErr); } });
  let andWait = false, thenAccept = false;
  const dirty = () => {
    const ed = $('#ed'), n = Object.keys(edited()).length; if (n) ed.dataset.dirty = '1'; else delete ed.dataset.dirty;
    keepDraft(d ? String(id) : null, on);
    $('#save').disabled = d ? !n && !$('#steptitle')?.value.trim() && !$('#ed .newtag-name')?.value.trim() : !ed.querySelector('[name=title]').value.trim();
  };
  $('#ed').addEventListener('input', dirty);
  for (const type of ['input', 'change']) $('#ed').addEventListener(type, () => { $('#err').textContent = ''; });   // about what was there before
  // with a new tag's name still open, the press goes to the button first (leaving the field would move it away)
  $('#save').addEventListener('mousedown', e => { if ($('#ed .newtag-name')) e.preventDefault(); });
  $('#ed').addEventListener('change', dirty);
  $('#steptitle')?.addEventListener('input', dirty);
  dirty();
  const repEnd = () => { body.querySelector('.rep-end').hidden = !(['month', 'year'].includes($('#ed [name=unit]').value) && $('#ed [name=at_date]').value.slice(8) > '28'); };
  $('#ed').addEventListener('input', repEnd); $('#ed').addEventListener('change', repEnd); repEnd();
  // the time at home, while a time in another zone is typed
  const tz = $('#ed [name=tz]'), home = () => {
    const [date, time] = ['at_date', 'at_time'].map(k => $(`#ed [name=${k}]`).value), z = zoneOf(tz.value), at = date && time && z !== S.data.home_tz ? inZone(date, time, z, S.data.home_tz) : null;
    body.querySelector('.tz-home').textContent = at ? `= ${short(at.date, true)} ${at.time} in ${tzShort(S.data.home_tz)}` : '';
  };
  $('#ed').addEventListener('input', home); home();
  tz.addEventListener('focus', () => tz.select());
  tz.addEventListener('change', () => { tz.value = zoneOf(tz.value); });
  const links = () => { body.querySelector('.links').innerHTML = reachLinks($('#ed [name=notes]').value); body.querySelectorAll('.links a').forEach(a => { a.className = 'chip'; }); };
  $('#ed [name=notes]').addEventListener('input', links); links();
  const cert = () => { $('#ed').dataset.certainty = $('#ed [name=certainty]:checked').value; };
  $('#ed').addEventListener('change', cert); cert();
  // a later (or earlier) start takes the end along: the time (it keeps its length), and the day
  const t0 = s?.at_time, t1 = s?.end_time, min = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  let endWas = t1;
  if (t0 && t1) $('#ed [name=at_time]').addEventListener('change', e => {
    const end = $('#ed [name=end_time]'), day = $('#ed [name=end_date]'), from = $('#ed [name=at_date]').value; if (!e.target.value || end.value !== endWas) return;
    const own = day.value || from, to = min(t1) + min(e.target.value) - min(t0), wrap = Math.floor(to / 1440), left = to - wrap * 1440;
    endWas = end.value = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
    const at = addDays(s.end_date && base?.vals.end_date?.[0] ? addDays(from, days(s.end_date, s.at_date)) : from, wrap);
    if (from && at !== own) setDate(day, at === from ? '' : at);
  });
  let start = s?.at_date ?? '';
  $('#ed').addEventListener('change', e => {
    const from = $('#ed [name=at_date]').value, end = $('#ed [name=end_date]'); if (!from || from === start || !e.target.closest('.datefield:has([name=at_date])')) return;
    if (start && end.value && end.value === base?.vals.end_date?.[0]) { const to = addDays(end.value, days(from, start)); setDate(end, to); base.moved = to; }
    else if (start && end.value && end.value === base?.moved) setDate(end, base.moved = addDays(end.value, days(from, start)));
    start = from;
  });
  $('#ed [name=unit]').addEventListener('change', e => { $('#ed').dataset.unit = e.target.value; });
  $('#ed').dataset.unit = r?.unit ?? '';
  // a range of days becomes one known day: the end of the range goes with it
  $('#ed').addEventListener('change', e => {
    if (e.target.name !== 'certainty' || base?.vals.certainty?.[0] !== 'window') return;
    const end = $('#ed [name=end_date]'), was = base.vals.end_date[0];
    if (e.target.value === 'fixed' && end.value === was) setDate(end, ''); else if (e.target.value === 'window' && !end.value) setDate(end, was);
  });
  const kind = () => {
    const k = $('#ed').dataset.kind = $('#ed [name=kind]:checked').value, range = $('#ed [name=certainty]:checked').value === 'window';
    body.querySelector('.start-label').textContent = range || k === 'event' ? 'Starts' : k === 'due' ? 'Due' : 'Date';
  };
  $('#ed').addEventListener('change', e => { if (e.target.name === 'type') $('#ed').dataset.type = e.target.value; if (e.target.name === 'kind' || e.target.name === 'certainty') kind(); });
  kind();
  $('#ed').onsubmit = async e => {
    e.preventDefault(); if (e.target.inert) return;                    // being saved already
    if (makingTag) { const { submitter } = e, wait = andWait; if (!await makingTag()) return; await new Promise(r => setTimeout(r)); if (wait) andWait = true;   /* a form ignores a submit asked for while this one is still being handled */  $('#ed')?.requestSubmit(submitter ?? undefined); andWait = false; return; }   // a tag typed and not entered yet belongs to it
    const fd = new FormData(e.target), g = k => fd.get(k) ?? '';
    if (!g('at_date')) for (const k of ['at_time', 'end_date', 'end_time']) fd.set(k, '');   // no day: no time either
    if (!g('at_time') && !(d && edited().end_time && g('end_time'))) fd.set('end_time', '');   // all day: no end time either
    const type = e.target.dataset.type, dated = type !== 'todo';
    if (dated && !g('at_date') && !d?.chain) {   // only a later step of a chain can do without (the server knows which)
      $('#ed .when-card .date-text').focus(); return showErr(new Error('It needs a date. No date? Make it a to-do.')); }
    const ch0 = d ? edited() : {}, full = {
      title: g('title'), summary: g('summary'), state: g('state'), notes: g('notes'), tags: fd.getAll('tag'),
      schedule: type === 'todo' ? undefined : dated ? { kind: g('kind'), at_date: g('at_date'), at_time: g('at_time'), end_date: g('end_date'), end_time: g('end_time'), tz: zoneOf(g('tz')), certainty: g('certainty') } : null,
      recurrence: type === 'todo' ? undefined : dated && g('unit') ? { unit: g('unit'), every: Number(g('every') || 1), until_date: g('until_date') } : null,
      type, seen: ch0.type ? { type: base.vals.type[0] } : undefined,
    };
    const later = d ? [] : thenSteps(body.querySelector('.then'));
    if (later.length && dated) full.steps = later;
    else if (later.length) full.notes = [full.notes, `Later:\n${later.map(s => `- ${s.title}`).join('\n')}`].filter(Boolean).join('\n\n');   // a to-do has no steps: what was typed is not lost
    if (dated && g('at_date')) full.alerts = JSON.parse(g('alerts') || 'null');
    // an item that exists: only what was edited here
    const base0 = base.vals, ch = edited(), any = (...ks) => ks.some(k => k in ch);
    let payload = full;
    if (d && !ch.type) {
      payload = Object.fromEntries(['title', 'summary', 'state', 'notes', 'alerts'].filter(k => k in ch && full[k] !== undefined).map(k => [k, full[k]]));
      if (TEXTS.some(k => k in ch)) payload.seen = Object.fromEntries(TEXTS.filter(k => k in ch).map(k => [k, base.seen[k]]));
      if (ch.tag) Object.assign(payload, tagEdits(ch.tag));
      const when = any('at_date', 'at_time', 'end_date', 'end_time', 'certainty') ? ['at_date', 'at_time', 'end_date', 'end_time', 'certainty'] : [], sched = [...when, ...['kind', 'tz'].filter(k => k in ch)];
      if (when.length) payload.seen = { ...payload.seen, schedule: Object.fromEntries(when.map(k => [k, base.vals[k]?.[0] ?? ''])) };
      if (sched.length) payload.schedule = Object.fromEntries(sched.map(k => [k, full.schedule[k]]));
      if (any('unit', 'every', 'until_date')) payload.recurrence = full.recurrence;
    }
    // another time for a series that runs already: from a day on, or for its past dates too?
    if (r && (s.at_date < S.data.today || on > s.at_date) && any('at_time', 'end_time', 'tz') && !any('at_date', 'unit', 'every')) return goOnFrom(d, full, on, payload);
    const wait = andWait, acc = thenAccept; thenAccept = false;
    const occChanged = any('occ_state', 'occ_date', 'occ_time'), restChanged = !d || Object.keys(payload).length > 0;
    e.target.inert = true;                                             // what is typed on meanwhile would be lost
    try {
      const res = await thenNext(async () => {
        const one = occChanged && await api('/api/occurrences', { item_id: d.id, on_date: on, state: g('occ_state'), date: g('occ_date') || (g('occ_time') ? on : null), time: g('occ_time') });
        const out = !d ? await api('/api/items', payload).then(x => { joinUndo(1 + madeTags); madeTags = 0; return x; }) : restChanged ? await api(`/api/items/${encodeURIComponent(id)}`, payload, 'PATCH') : { ...d, save: one?.save };
        if (d) await makeStep();                                       // typed under Chain and not added yet: saved too
        base = null; dropDraft();                                     // saved: nothing to keep
        if (r && (any('at_date', 'unit', 'every'))) pane.on = null;      // other dates now
        return out;
      });
      if (d && acc) { await api('/api/drafts/accept', { id }); await load(); toast('Saved and accepted', { undo: false }); return isDesktop() ? pane.refresh() : pane.deselect({ force: true }); }
      if (d) {
        // the form still showed the day it was opened with: say so if an agent moved it meanwhile
        const day0 = base0.at_date?.[0], day1 = res.schedule?.at_date, theirs = !ch.type && !r && !ch.at_date && day0 && day1 && day0 !== day1 ? ` Its date was changed elsewhere meanwhile: ${short(day0)} → ${short(day1, true)}` : '';
        toast(theirs ? `Saved.${theirs}` : !ch.type ? (ch.at_date && g('at_date') ? `Saved: ${short(res.schedule?.home_time?.date ?? g('at_date'), true)}` : 'Saved') : type === 'todo' ? 'Now on your to-do list' : `Now on your Schedule: ${short(g('at_date'), true)}`);
        if (isDesktop()) return pane.refresh();
        return pane.deselect({ force: true });                         // a phone: back to the list, as after creating
      }
      const hidden = type !== 'todo' === (S.tab === 'agenda') && nFilters() && !document.querySelector(`#view tr.row[data-id="${res.id}"]`) ? ' (the filters hide it)' : '';
      toast((type === 'todo' ? `Added to your to-dos${later.length ? ', the later steps in its notes' : ''}` : `Added: ${short(res.schedule?.home_time?.date ?? g('at_date'), true)}`) + hidden);
      if (isDesktop()) pane.set({ sel: String(res.id) }, { force: true, rerender: true }); else pane.deselect({ force: true });   // a phone: back to the list
      revealRow(res.id);
      if (wait) openWaitDialog(res.id, true);
    } catch (err) {
      if (d?.recurrence && full.recurrence && /already marked or moved|would drop its dates/.test(err.message)) return goOnFrom(d, full, on);
      if (r && /is not a date of this series/.test(err.message)) { moved = true; pane.on = null; await load(); await renderItem(id); return $('#err').textContent = 'Not saved: the dates of this series were changed elsewhere meanwhile. These are the new ones.'; }
      if (err.stale) { await load(); await renderItem(id); return $('#err').textContent = err.message; }
      if (err.theirs) return keepWhich(err.theirs, showErr);
      showErr(err);
    } finally { e.target.inert = false; }
  };
}

// "+ New" among the tags turns into a field: Enter makes the tag and ticks it, the rest of the form stays as it is
let makingTag = null;                                                // while its name is being typed: makes it
let madeTags = 0;                                                    // in this form: they go with it on Undo
function newTag(chip) {
  const f = Object.assign(document.createElement('input'), { className: 'chip newtag-name', maxLength: 60, placeholder: 'New tag' });
  chip.replaceWith(f); f.focus();
  let ended = null;
  const end = make => ended ??= Promise.resolve().then(() => finish(make)).finally(() => { makingTag = null; });
  makingTag = () => end(true);
  const finish = async make => {
    const label = f.value.trim();
    if (!make || !label) { f.replaceWith(chip); return true; }
    try {
      const known = S.data.tags.find(t => t.label.toLowerCase() === label.toLowerCase());
      const color = TAG_COLORS.find(c => !S.data.tags.some(t => t.color?.toLowerCase() === c)) ?? TAG_COLORS[S.data.tags.length % TAG_COLORS.length];   // one that no other tag has
      const boxes = [...$('#ed').querySelectorAll('[name=tag]')], old = known && boxes.find(b => b.value === known.label);
      if (old) old.checked = true;
      else {
        if (!known) { const { key } = await api('/api/ref/tags', { label, color }); madeTags++; S.data.tags.push(S.tagMap[key] = { label: key, archived: 0, color, summary: null }); }
        f.insertAdjacentHTML('beforebegin', `<label class="chip"><input type="checkbox" name="tag" value="${h(known?.label ?? label)}" checked>${tagDot(known ?? { color })}${h(known?.label ?? label)}</label>`);
      }
      f.replaceWith(chip); $('#ed').dispatchEvent(new Event('input', { bubbles: true })); if (isDesktop()) chip.focus();
      return true;
    } catch (err) { f.replaceWith(chip); $('#err').textContent = err.message; return false; }
  };
  f.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); end(true); } else if (e.key === 'Escape') { e.stopPropagation(); end(false); } });
  f.addEventListener('blur', () => end(true));
}

// a new item may land far down the list: bring its row into view
function revealRow(id) {
  const row = document.querySelector(`#view tr.row[data-id="${id}"]`); if (!row) return;
  const sc = listScroller(), b = row.getBoundingClientRect(), v = sc === document.scrollingElement ? { bottom: innerHeight - 80 } : sc.getBoundingClientRect();
  if (offsetIn(row, sc) < 0 || b.bottom > v.bottom) row.scrollIntoView({ block: 'center' });
}

// The start or rhythm of a series changed after some of its dates were marked, or its start moved past some of its dates:
// those stay with this item, which ends, and a new item goes on from a day you choose.
// on: the date of the series that is open in the pane; moved to a later day, it does not stay as well
// change: only the time changed, so it can also be for all its dates (what to save then)
function goOnFrom(d, payload, on, change) {
  const s = payload.schedule, last = S.data.occurrences.filter(o => o.item_id === d.id).map(o => o.on_date).sort().at(-1) ?? '';
  const from = change ? (on > s.at_date && on >= S.data.today ? on : d.recurrence.next_open_dates.find(x => x.on_date > d.schedule.at_date && x.on_date >= S.data.today)?.on_date ?? '') : s.at_date > last ? s.at_date : d.recurrence.next_open_dates.find(x => x.on_date > last)?.on_date ?? '';
  const dlg = openDialog(`<form method="dialog"><h3>From when on?</h3>
    <p class="sub">${last && !change ? `Dates up to ${short(last, true)} are marked already and stay as they are.` : 'Its dates before that day stay as they are.'} The series goes on with your changes${change && s.at_time ? ` (${[s.at_time, s.end_time].filter(Boolean).join('–')})` : ''}, as a new item, from this day:</p>
    <label>First new date</label>${dateField('from', from, 'required')}<span class="sub gone"></span>
    <div class="err"></div><div class="toolbar"><button class="btn btn-primary" value="save">Go on from here</button><button class="btn" value="cancel" formnovalidate>Cancel</button>${change ? '<span class="grow"></span><button class="btn" value="all" formnovalidate title="Also the ones before that day">All its dates</button>' : last ? '' : '<span class="grow"></span><button class="btn" value="whole" formnovalidate title="It really starts later: the dates before go">All of it starts later</button>'}</div></form>`);
  const fm = dlg.querySelector('form'), span = { day: 1, weekday: 1, week: 7, month: 31, year: 366 }[d.recurrence.unit] * d.recurrence.every;
  const gone = () => { const n = fm.from.value ? days(fm.from.value, on) : 0; return !change && on > last && n > 0 && n < span ? on : null; };
  const say = () => { fm.querySelector('.gone').textContent = gone() ? `It takes the place of ${short(on, true)}.` : ''; };
  fm.addEventListener('input', say); say();
  fm.onsubmit = async e => {
    if (e.submitter?.value === 'cancel') return;
    e.preventDefault();
    try {
      if (e.submitter?.value === 'all') { await api(`/api/items/${d.id}`, change, 'PATCH'); base = null; dropDraft(); dlg.close(); await load(); toast('Saved for all its dates'); return pane.set({ sel: String(d.id) }, { force: true, rerender: true }); }
      if (e.submitter?.value === 'whole') {
        await api(`/api/items/${d.id}`, { schedule: { ...s, whole: true }, recurrence: payload.recurrence ?? undefined }, 'PATCH');
        dlg.close(); pane.on = null; await load(); toast(`Starts ${short(s.at_date, true)}`); return pane.set({ sel: String(d.id) }, { force: true, rerender: true });
      }
      const res = await api(`/api/items/${d.id}/split`, { instead_of: gone(), schedule: { ...s, at_date: e.target.from.value, end_date: s.end_date && s.at_date ? addDays(e.target.from.value, days(s.end_date, s.at_date)) : '' }, recurrence: payload.recurrence ?? undefined });
      dlg.close(); base = null; dropDraft(); await load(); toast(`From ${short(res.schedule.home_time?.date ?? res.schedule.at_date, true)} on it goes on as #${res.id}`); if (isDesktop()) pane.set({ sel: String(res.id) }, { force: true }); else pane.deselect({ force: true });
    } catch (err) { dlg.querySelector('.err').textContent = err.message; }
  };
}

// An agent changed the text that was edited here: which one to keep, or both (notes); then it saves.
function keepWhich(theirs, showErr) {
  const label = { title: 'Title', summary: 'Summary', notes: 'Notes' }, keys = Object.keys(theirs), mine = k => $(`#ed [name=${k}]`).value;
  const dlg = openDialog(`<h3>Changed by an agent meanwhile</h3><p class="sub">You both changed ${keys.map(k => label[k].toLowerCase()).join(' and ')}. Nothing is saved yet.</p>
    ${keys.map(k => `<h4 class="sec">${label[k]}: theirs</h4><div class="card versus">${h(theirs[k]) || '<span class="sub">empty</span>'}</div><h4 class="sec">Yours</h4><div class="card versus">${h(mine(k)) || '<span class="sub">empty</span>'}</div>`).join('')}
    <div class="toolbar">${'notes' in theirs ? '<button type="button" class="btn btn-primary" data-keep="both">Keep both notes</button>' : ''}<button type="button" class="btn" data-keep="mine">Keep mine</button><button type="button" class="btn" data-keep="theirs">Keep theirs</button></div>`);
  $('#toast').hidden = true;
  showErr(new Error('Not saved: an agent changed the same text meanwhile.'));
  dlg.addEventListener('click', e => {
    const how = e.target.dataset?.keep; if (!how) return;
    for (const k of keys) {
      const f = $(`#ed [name=${k}]`);
      if (how === 'theirs') f.value = theirs[k]; else if (how === 'both' && k === 'notes') f.value = `${theirs[k].trimEnd()}\n\n${f.value}`;
      base.vals[k] = [theirs[k]]; base.seen[k] = theirs[k];
      f.dispatchEvent(new Event('input', { bubbles: true }));
    }
    dlg.close(); $('#err').textContent = ''; $('#ed').requestSubmit($('#save'));
  });
}

// Long tag lists: show the first TAG_LINES lines; a small chip at the end reveals the rest (and says how many of
// the hidden ones are ticked, so nothing selected is ever out of sight without a hint).
const TAG_LINES = 5;
let tagsOpen = false;
function clampTags(box) {
  if (!box) return;
  if (!box._ro) {   // re-fit when the pane is resized
    let w = box.clientWidth;
    box._ro = new ResizeObserver(() => { if (box.clientWidth !== w) { w = box.clientWidth; clampTags(box); } });
    box._ro.observe(box);
  }
  const chips = [...box.querySelectorAll('label.chip')];
  box.querySelector('.chip.more')?.remove();
  chips.forEach(c => { c.hidden = false; });
  const tops = [...new Set(chips.map(c => c.offsetTop))];
  if (tops.length <= TAG_LINES || tagsOpen) {
    if (tops.length > TAG_LINES) box.append(moreChip(box, 'Show fewer tags', '▴'));
    return;
  }
  const cut = tops[TAG_LINES - 1];
  const hide = chips.filter(c => c.offsetTop > cut);
  hide.forEach(c => { c.hidden = true; });
  const btn = moreChip(box, '', '');
  box.append(btn);
  for (;;) {   // the toggle sits on the last shown line: give it room by hiding chips from the end of that line
    const ticked = hide.filter(c => c.querySelector('input').checked).length;
    btn.textContent = `+${hide.length}${ticked ? ` · ${ticked} on` : ''} ▾`;
    btn.title = `Show all tags (${hide.length} more${ticked ? `, ${ticked} of them ticked` : ''})`;
    if (btn.offsetTop <= cut) break;
    const last = chips.filter(c => !c.hidden).pop(); last.hidden = true; hide.unshift(last);
  }
}
function moreChip(box, title, text) {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: 'chip more', title, textContent: text });
  b.onclick = () => { tagsOpen = !tagsOpen; clampTags(box); };
  return b;
}

// Delete for good (only here, never by an agent): two prompts, the first saying what goes with it.
async function deleteItem(d) {
  const n = S.data.occurrences.filter(o => o.item_id === d.id).length, steps = d.chain?.steps.length;
  const also = ['its notes, waits and change history', n && 'the dates of it you marked', steps && 'its place in the chain (the other steps stay)'].filter(Boolean);
  const name = `<p class="sub">#${d.id} ${h(d.title)}</p>`;
  if (!await ask({ title: 'Delete this for good?', html: `${name}<p>This also removes ${also.length > 1 ? `${also.slice(0, -1).join(', ')} and ${also.at(-1)}` : also[0]}. If it is finished or off, set it to Done or Dropped instead.</p>`, yes: 'Delete…' })) return;
  if (!await ask({ title: 'Really delete it?', html: `${name}<p>It cannot be brought back.</p>`, yes: 'Delete for good', last: true })) return;
  await thenNext(async () => { await api(`/api/items/${d.id}/delete`, { title: d.fields.title }); pane.deselect({ force: true }); });
  toast(`Deleted “${d.title}”`);
}

// The Chain section (scheduled items only): the steps of the process this item is part of, in order, with the chain's
// name; a field for a later step, which needs no date yet; and a way to add an item that exists already.
let stepKind = 'aim';   // the kind the last step added had
function chainFold(id, chain) {
  const steps = chain?.steps ?? [], label = chain && chainLabel(chain.id);
  const dated = S.data.items.filter(i => i.at_date && String(i.id) !== String(id) && (!chain || i.chain_id !== chain.id)).sort((a, b) => (a.day ?? a.at_date).localeCompare(b.day ?? b.at_date));
  const loose = S.data.items.filter(i => i.type === 'todo' && i.state === 'open').sort((a, b) => a.position - b.position);
  const opt = i => `<option value="${h(i.id)}">${i.day ? `${h(short(i.day))} · ` : ''}#${i.id} ${h(i.title)}${i.chain_id != null ? ` (${h(chainLabel(i.chain_id).name)})` : ''}</option>`;
  const pick = (sel, text, btn, btnText) => (dated.length || loose.length ? `<div class="lrow ladd"><select id="${sel}"><option value="">${text}</option><optgroup label="To-dos (it becomes a later step)">${loose.map(opt).join('')}</optgroup><optgroup label="Scheduled">${dated.map(opt).join('')}</optgroup></select><button type="button" class="btn btn-sm" id="${btn}">${btnText}</button></div>` : '');
  const add = `<div class="lrow ladd stepnew"><input id="steptitle" maxlength="200" placeholder="${chain ? 'And then? No date needed' : 'What comes after this? No date needed'}" autocomplete="off">${seg('stepkind', stepKind, Object.keys(KIND).map(k => [k, '', kindIcon(k, true)]))}<button type="button" class="btn btn-sm" id="stepadd">Add</button></div>`;
  if (!chain) return `<details class="fold" data-fold="chain"><summary class="sec">Chain <span class="sub">none</span></summary>
      <section class="card list-card">${add}${pick('chainwith', 'Or chain it with…', 'chainjoin', 'Chain')}</section>
    </details>`;
  // the undated steps between two dated ones can be dragged among themselves
  let run = 0;
  const line = (x, k) => {
    const it = S.itemMap[x.id], me = String(x.id) === String(id), st = it ? shownState(it) : x.state, closed = CLOSED.includes(x.state);
    if (it?.at_date) run = k + 1;
    const near = s => s && !S.itemMap[s.id]?.at_date, drag = !it?.at_date && run > 0 && (near(steps[k + 1]) || (k > run && near(steps[k - 1])));
    return `<div class="lrow chainstep${me ? ' cur' : ''}${it?.at_date ? '' : ' undated'}${closed ? ' closed' : ''}" data-id="${h(x.id)}"${drag ? ` data-host="${steps[run - 1].id}"` : ''}><span class="ldate">${it?.at_date ? h(short(it.day)) : closed ? (it?.closed_day ? h(short(it.closed_day)) : '') : (drag ? grip() : '') + (it?.is_next ? 'now' : 'later')}</span>
          <span class="st-${st} sticon" title="${h(ST_LABEL[st])}${st === 'waiting' ? ` on ${h(it.wait_contact)}` : ''}">${stIcon(st)}</span>
          ${me ? `<span class="ltext"><span class="sub">#${x.id}</span> <b>${h(x.title)}</b></span>${it?.at_date ? '<button type="button" class="btn btn-ghost btn-sm" data-chainleave title="Take this item out of the chain">Leave</button>' : ''}`
               : `<a href="#" class="ltext" data-open="${h(x.id)}"><span class="sub">#${x.id}</span> ${h(x.title)}</a>`}</div>`;
  };
  return `<details class="fold" data-fold="chain"><summary class="sec">Chain <span class="sub">${h(label.name)} · ${steps.length} step${steps.length > 1 ? 's' : ''}</span></summary>
      <section class="card list-card">
        <div class="lrow ladd">${label.tag ? tagDot(label.tag) : ''}<input id="chainname" value="${h(chain.name ?? '')}" maxlength="80" placeholder="${h(label.tag ? `${label.tag.label} chain` : 'Name this chain')}" title="The chain's name (empty: called after its main tag)"></div>
        ${steps.map(line).join('')}
        ${add}${pick('chainstep', 'Or add an existing item…', 'chainadd', 'Add')}
      </section>
    </details>`;
}
sortable('#pane-body .chainstep[data-host]', async (rows, row) => {
  const above = rows[rows.indexOf(row) - 1];
  await api('/api/chains', { item_id: Number(row.dataset.id), after_id: Number(above ? above.dataset.id : row.dataset.host) });
  setTimeout(() => pane.refresh());
});
