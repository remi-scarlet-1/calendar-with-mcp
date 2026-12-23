// Item editor in the details pane: one item (id) or a blank new-item form (null).
import { $, h } from './util.js';
import { KIND, kindIcon, ST_LABEL, stIcon, tagDot, frow as row, segRadio as seg, sortable, grip } from './ui.js';
import { S, CLOSED, api, load, toast, short } from './core.js';
import { pane } from './pane.js';
import { openWaitDialog } from './wait.js';
import { dateField } from './datefield.js';
import { linesHtml, historyCard, agentNotice } from './history.js';
import { chainLabel } from './chains.js';
import { thenNext } from './steps.js';
import { ask } from './dialog.js';

// time zones: the home zone and UTC first, then every zone the browser knows
const tzShort = tz => tz.split('/').pop().replaceAll('_', ' ');
const tzList = () => `<datalist id="tz-list">${[...new Set([S.data.home_tz, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])].map(z => `<option value="${h(z)}">`).join('')}</datalist>`;
const openFolds = new Set(['chain']);                              // which folded sections (chain, changes) are open

export async function renderItem(id) {
  const d = id ? await api(`/api/items/${encodeURIComponent(id)}`) : null;
  if (id ? String(id) !== pane.sel : !pane.isNew(pane.sel)) return;   // a newer selection won while this one loaded
  const f = d?.fields ?? { state: 'open', type: S.tab === 'todos' ? 'todo' : 'commitment' };
  const s = d?.schedule, r = d?.recurrence;
  const ownTags = d ? d.tags : [...S.tags];
  const pend = S.pendingBy[id] ?? [];
  // the agent's unreviewed changes on this item, spelled out in the notice (field: old → new)
  const pendLines = linesHtml((d?.recent_changes ?? []).filter(c => pend.includes(c.seq)));
  const w = d?.waiting;
  pane.title = d ? { id: d.id, text: d.title } : { text: 'New item' };
  const body = $('#pane-body');
  body.scrollTop = 0;
  const kindOpts = Object.entries(KIND).map(([k, [label]]) => [k, label, kindIcon(k, true)]);
  const stOpts = ['open', 'done', 'dropped'].map(v => [v, ST_LABEL[v], `<span class="st-${v} sticon">${stIcon(v)}</span>`]);
  const fu = w && (w.follow_up_due ? `<b class="fu-due">follow up ${short(w.follow_up_on, true)}</b>` : `follow up ${short(w.follow_up_on, true)}`);
  body.innerHTML = `
    ${d?.draft ? `<div class="notice"><span>Draft added by an agent, not yet accepted.</span><span class="acts"><button class="btn good" data-dacc>Accept</button><button class="btn bad" data-drej>Reject (delete)</button></span></div>`
      : pend.length ? agentNotice(pendLines) : ''}
    <form id="ed" class="ed" data-type="${h(f.type)}" autocomplete="off">
      <section class="card ed-head">
        ${row('Title', '<input class="ed-title" name="title" value="' + h(f.title) + '" required placeholder="What it is">')}
        ${row('Summary', '<input class="ed-summary" name="summary" value="' + h(f.summary) + '" maxlength="200" placeholder="One line">')}
        ${row('Type', !d ? `${seg('type', f.type, [['commitment', 'Scheduled'], ['todo', 'To-do']])}<span class="sub only-commitment">has a date</span><span class="sub only-todo">no date, in your own order</span>`
          : f.type === 'todo' ? `<span class="sub only-todo">To-do · no date</span><span class="sub only-commitment">Scheduled, once you save</span>
             <span class="acts"><button type="button" class="btn btn-sm only-todo" data-convert="commitment" title="Move it to your Schedule">Give it a date…</button><button type="button" class="btn btn-sm only-commitment" data-convert="todo">Keep as to-do</button></span>`
          : '<span class="sub">Scheduled</span>')}
        ${row('State', seg('state', f.state, stOpts))}
        ${d && f.state === 'open' ? row('Waiting', w
          ? `<span class="wait-line">On <b>${h(w.on.name)}</b> since ${short(w.since, true)} (${w.days} d) · ${fu}${w.note ? ` · ${h(w.note)}` : ''}</span>
             <span class="acts"><button type="button" class="btn btn-sm" data-waitedit>Change</button><button type="button" class="btn btn-sm" data-waitend>They answered</button></span>`
          : '<span class="sub">Not waiting on anyone</span><span class="acts"><button type="button" class="btn btn-sm" data-waitedit>Wait on someone…</button></span>') : ''}
      </section>

      <div class="only-commitment">
        <h4 class="sec">Date</h4>
        <section class="card when-card">
          ${row('Kind', `${seg('kind', s?.kind ?? (d ? 'aim' : 'due'), kindOpts)}<span class="sub only-aim">you set this date yourself</span>`)}
          ${s && !s.at_date ? row('', `<span class="sub">${d.needs_date ? 'Its turn has come: set a date, or say who you are waiting on.' : 'No date yet. It comes up once the steps before it are done or dropped.'}</span>`) : ''}
          ${row('Starts', `${dateField('at_date', s?.at_date)}<input type="time" name="at_time" value="${h(s?.at_time)}">`)}
          ${row('Ends', `${dateField('end_date', s?.end_date)}<input type="time" name="end_time" value="${h(s?.end_time)}">`)}
          ${row('Day', `${seg('certainty', s?.certainty ?? 'fixed', [['fixed', 'Fixed'], ['window', 'Not known yet']])}
            <span class="inl"><span class="flabel">Time zone</span><input name="tz" class="tz" list="tz-list" required autocomplete="off" title="The zone the source states the time in (IANA name)" value="${h(s?.tz ?? S.data.home_tz)}">${tzList()}</span>${s?.home_time?.original ? `<span class="sub">= ${short(s.home_time.date, true)} ${h(s.home_time.time)} in ${h(tzShort(S.data.home_tz))}</span>` : ''}`)}
          ${row('Repeats', `<span class="rep-every">every <input name="every" type="number" min="1" value="${h(r?.every ?? 1)}"></span><select name="unit">${[['', 'Never'], ['day', 'day(s)'], ['week', 'week(s)'], ['month', 'month(s)'], ['year', 'year(s)']].map(([v, l]) => `<option value="${v}" ${v === (r?.unit ?? '') ? 'selected' : ''}>${l}</option>`).join('')}</select><span class="rep-until">until ${dateField('until_date', r?.until_date, 'title="Last date of the series; empty = no end"')}</span>`)}
          ${r?.next_open_dates?.length ? row('Upcoming', `<span class="days" title="The next open dates of this series; the one you opened it from is highlighted">${r.next_open_dates.map(x => `<span class="chip" data-day="${x}">${short(x)}</span>`).join('')}</span>`) : ''}
        </section>
      </div>

      <h4 class="sec">Tags</h4>
      <div class="tags tag-pick">${S.data.tags.map(t => `<label class="chip"><input type="checkbox" name="tag" value="${h(t.label)}" ${ownTags.includes(t.label) ? 'checked' : ''}>${tagDot(t)}${h(t.label)}</label>`).join('')}</div>

      <h4 class="sec">Notes</h4>
      <textarea class="card" name="notes" placeholder="Anything worth knowing about this item">${h(f.notes)}</textarea>

      <div class="ed-foot">${d && !d.draft ? '<button type="button" class="btn bad" data-delete>Delete…</button>' : ''}<span class="err" id="err"></span><button class="btn btn-primary" type="submit" id="save">${d ? 'Save' : 'Create'}</button></div>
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
  pane.drawTitle(d ? (s?.at_date ?? null) : null);
  clampTags($('#pane-body .tag-pick'));
  const showErr = err => { $('#err').textContent = err.message; toast(err.message); };
  const done = async msg => { if (msg) toast(msg); await load(); pane.refresh(); };
  body.onclick = async e => {
    const t = e.target;
    try {
      if (t.dataset.open) { e.preventDefault(); return pane.select(t.dataset.open); }
      if (t.dataset.pacc !== undefined) { const r = await api('/api/reviews/ok', { item_id: id }); return done(r.also_items.length ? `Accepted (also the agent's changes on ${r.also_items.map(x => '#' + x).join(', ')}, saved with it)` : 'Accepted'); }
      if (t.dataset.prev !== undefined) { await api('/api/reviews/revert', { seqs: pend }); return done('Reverted'); }
      if (t.dataset.dacc !== undefined) { await api('/api/drafts/accept', { id }); return done('Accepted'); }
      if (t.dataset.drej !== undefined) { if (!await ask({ title: 'Reject and delete this draft?', html: `<p class="sub">#${id} ${h(d.title)}</p>`, yes: 'Reject' })) return; await api('/api/drafts/reject', { id }); toast('Draft rejected'); pane.deselect({ force: true }); return load(); }
      if (t.id === 'chainjoin') { const w = $('#chainwith').value; if (!w) return; await api('/api/chains', { item_id: id, with_id: Number(w) }); return done(); }
      if (t.id === 'chainadd') { const w = $('#chainstep').value; if (!w) return; await api('/api/chains', { item_id: Number(w), chain_id: d.chain.id }); return done(); }
      if (t.dataset.chainleave !== undefined) { await api('/api/chains', { item_id: id, leave: true }); return done('Taken out of the chain'); }
      if (t.dataset.waitedit !== undefined) return openWaitDialog(id);
      if (t.dataset.waitend !== undefined) { await thenNext(() => api('/api/waits/end', { item_id: id })); toast('Stopped waiting'); return pane.refresh(); }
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
  const addStep = async () => {
    const title = $('#steptitle').value.trim(); if (!title) return $('#steptitle').focus();
    await api('/api/items', { title, type: 'commitment', schedule: { kind: 'aim' }, chain: { with_id: d.id } });
    await done('Step added');
  };
  $('#steptitle')?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addStep().catch(showErr); } });
  const snap = () => $('#ed').dataset.type + JSON.stringify([...new FormData($('#ed')).entries()]);
  const clean = d ? snap() : null;
  const dirty = () => { $('#save').disabled = d ? snap() === clean : !$('#ed [name=title]').value.trim(); };
  $('#ed').addEventListener('input', dirty);
  $('#ed').addEventListener('change', dirty);
  dirty();
  const kind = () => { $('#ed').dataset.kind = $('#ed [name=kind]:checked').value; };
  $('#ed').addEventListener('change', e => { if (e.target.name === 'type') $('#ed').dataset.type = e.target.value; if (e.target.name === 'kind') kind(); });
  kind();
  $('#ed').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target), g = k => fd.get(k) ?? '';
    const type = e.target.dataset.type, dated = type !== 'todo';
    if (dated && !g('at_date') && !d?.chain) {   // only a later step of a chain can do without (the server knows which)
      const x = $('#ed [name=at_date]'); x.focus(); return showErr(new Error('A scheduled item needs a date. If only a range is known, set Starts and Ends and choose Day: Not known yet. If it follows something else, add it as a step of that item’s chain. Otherwise make it a to-do.')); }
    const payload = {
      title: g('title'), summary: g('summary'), state: g('state'), notes: g('notes'), tags: fd.getAll('tag'),
      schedule: type === 'todo' ? undefined : dated ? { kind: g('kind'), at_date: g('at_date'), at_time: g('at_time'), end_date: g('end_date'), end_time: g('end_time'), tz: g('tz'), certainty: g('certainty') } : null,
      recurrence: type === 'todo' ? undefined : dated && g('unit') ? { unit: g('unit'), every: Number(g('every') || 1), until_date: g('until_date') } : null,
    };
    if (type !== d?.fields.type) payload.type = type;
    try {
      const res = await thenNext(() => (d ? api(`/api/items/${encodeURIComponent(id)}`, payload, 'PATCH') : api('/api/items', payload)));
      toast(d ? 'Saved' : `Created #${res.id}`); pane.set({ sel: String(res.id) }, { force: true, rerender: true });
    } catch (err) { showErr(err); }
  };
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
  const n = d.recurrence?.recorded_occurrences.length, steps = d.chain?.steps.length;
  const also = ['its notes, waits and change history', n && 'the dates of it you marked', steps && 'its place in the chain (the other steps stay)'].filter(Boolean);
  const name = `<p class="sub">#${d.id} ${h(d.title)}</p>`;
  if (!await ask({ title: 'Delete this for good?', html: `${name}<p>This also removes ${also.length > 1 ? `${also.slice(0, -1).join(', ')} and ${also.at(-1)}` : also[0]}. If it is finished or off, set it to Done or Dropped instead.</p>`, yes: 'Delete…' })) return;
  if (!await ask({ title: 'Really delete it?', html: `${name}<p>It cannot be brought back.</p>`, yes: 'Delete for good', last: true })) return;
  await thenNext(async () => { await api(`/api/items/${d.id}/delete`, { title: d.fields.title }); pane.deselect({ force: true }); });
  toast(`Deleted “${d.title}”`);
}

// The Chain section (scheduled items only): the steps of the process this item is part of, in order, with the chain's
// name; a field for a later step, which needs no date yet; and a way to add an item that exists already.
function chainFold(id, chain) {
  const steps = chain?.steps ?? [], label = chain && chainLabel(chain.id);
  const dated = S.data.items.filter(i => i.at_date && String(i.id) !== String(id) && (!chain || i.chain_id !== chain.id)).sort((a, b) => a.at_date.localeCompare(b.at_date));
  const pick = (sel, text, btn, btnText) => (dated.length ? `<div class="lrow ladd"><select id="${sel}"><option value="">${text}</option>${dated.map(i =>
    `<option value="${h(i.id)}">${h(short(i.at_date))} · #${i.id} ${h(i.title)}${i.chain_id != null ? ` (${h(chainLabel(i.chain_id).name)})` : ''}</option>`).join('')}</select><button type="button" class="btn btn-sm" id="${btn}">${btnText}</button></div>` : '');
  const add = '<div class="lrow ladd"><input id="steptitle" maxlength="200" placeholder="What comes after this? No date needed" autocomplete="off"><button type="button" class="btn btn-sm" id="stepadd">Add</button></div>';
  if (!chain) return `<details class="fold" data-fold="chain"><summary class="sec">Chain <span class="sub">none</span></summary>
      <section class="card list-card">${add}${pick('chainwith', 'Or chain it with…', 'chainjoin', 'Chain')}</section>
    </details>`;
  // the undated steps between two dated ones can be dragged among themselves
  let run = 0;
  const line = (x, k) => {
    const it = S.itemMap[x.id], me = String(x.id) === String(id), closed = CLOSED.includes(x.state);
    if (it?.at_date) run = k + 1;
    const near = s => s && !S.itemMap[s.id]?.at_date, drag = !it?.at_date && run > 0 && (near(steps[k + 1]) || (k > run && near(steps[k - 1])));
    return `<div class="lrow chainstep${me ? ' cur' : ''}${it?.at_date ? '' : ' undated'}${closed ? ' closed' : ''}" data-id="${h(x.id)}"${drag ? ` data-host="${steps[run - 1].id}"` : ''}><span class="ldate">${it?.at_date ? h(short(it.at_date)) : drag ? grip() + 'later' : it?.is_next ? 'now' : 'later'}</span>
          <span class="st-${h(x.state)} sticon" title="${h(ST_LABEL[x.state])}">${stIcon(x.state)}</span>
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
