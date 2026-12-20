// Item editor in the details pane: one item (id) or a blank new-item form (null).
import { $, h } from './util.js';
import { KIND, kindIcon, ST_LABEL, stIcon, tagDot, frow as row, segRadio as seg } from './ui.js';
import { S, api, load, toast, short } from './core.js';
import { pane } from './pane.js';
import { openWaitDialog } from './wait.js';
import { dateField } from './datefield.js';
import { linesHtml, historyCard, agentNotice } from './history.js';
import { chainLabel } from './chains.js';

// time zones: the home zone and UTC first, then every zone the browser knows
const tzShort = tz => tz.split('/').pop().replaceAll('_', ' ');
const tzList = () => `<datalist id="tz-list">${[...new Set([S.data.home_tz, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])].map(z => `<option value="${h(z)}">`).join('')}</datalist>`;
const openFolds = new Set();                              // which folded sections (chain, changes) are open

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
        ${row('Type', d ? `<span class="sub">${f.type === 'todo' ? 'To-do · your own' : 'Commitment · set by someone else'}</span>`
          : `${seg('type', f.type, [['commitment', 'Commitment'], ['todo', 'To-do']])}<span class="sub only-commitment">set by someone else</span><span class="sub only-todo">your own</span>`)}
        ${row('State', seg('state', f.state, stOpts))}
        ${d && f.state === 'open' ? row('Waiting', w
          ? `<span class="wait-line">On <b>${h(w.on.name)}</b> since ${short(w.since, true)} (${w.days} d) · ${fu}${w.note ? ` · ${h(w.note)}` : ''}</span>
             <span class="acts"><button type="button" class="btn btn-sm" data-waitedit>Change</button><button type="button" class="btn btn-sm" data-waitend>They answered</button></span>`
          : '<span class="sub">Not waiting on anyone</span><span class="acts"><button type="button" class="btn btn-sm" data-waitedit>Wait on someone…</button></span>') : ''}
      </section>

      <div class="only-commitment">
        <h4 class="sec">Date</h4>
        <section class="card when-card">
          ${row('Kind', seg('kind', s?.kind ?? 'due', kindOpts))}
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

      <div class="ed-foot"><span class="err" id="err"></span><button class="btn btn-primary" type="submit" id="save">${d ? 'Save' : 'Create'}</button></div>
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
      if (t.dataset.drej !== undefined) { if (!confirm('Reject and delete this draft?')) return; await api('/api/drafts/reject', { id }); toast('Draft rejected'); pane.deselect({ force: true }); return load(); }
      if (t.id === 'chainjoin') { const w = $('#chainwith').value; if (!w) return; await api('/api/chains', { item_id: id, with_id: Number(w) }); return done(); }
      if (t.id === 'chainadd') { const w = $('#chainstep').value; if (!w) return; await api('/api/chains', { item_id: Number(w), chain_id: d.chain.id }); return done(); }
      if (t.dataset.chainleave !== undefined) { await api('/api/chains', { item_id: id, leave: true }); return done('Taken out of the chain'); }
      if (t.dataset.waitedit !== undefined) return openWaitDialog(id);
      if (t.dataset.waitend !== undefined) { await api('/api/waits/end', { item_id: id }); return done('Stopped waiting'); }
    } catch (err) { showErr(err); }
  };
  // the chain's name: saved when you leave the field or press Enter (empty = called after its main tag again)
  const nm = $('#chainname');
  if (nm) {
    const save = async () => { if (nm.value.trim() === (d.chain.name ?? '')) return; try { await api(`/api/chains/${d.chain.id}`, { name: nm.value }); done('Chain renamed'); } catch (err) { showErr(err); } };
    nm.addEventListener('change', save);
    nm.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); nm.blur(); } });
  }
  const snap = () => JSON.stringify([...new FormData($('#ed')).entries()]);
  const clean = d ? snap() : null;
  const dirty = () => { $('#save').disabled = d ? snap() === clean : !$('#ed [name=title]').value.trim(); };
  $('#ed').addEventListener('input', dirty);
  $('#ed').addEventListener('change', dirty);
  dirty();
  $('#ed').addEventListener('change', e => { if (e.target.name === 'type') $('#ed').dataset.type = e.target.value; });
  $('#ed').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target), g = k => fd.get(k) ?? '';
    const type = d ? f.type : g('type'), dated = type !== 'todo';   // a commitment always has a date
    if (dated && !g('at_date')) { const x = $('#ed [name=at_date]'); x.focus(); return showErr(new Error('A commitment always has a date. If only a range is known, set Starts and Ends and choose Day: Not known yet. If nothing is announced yet, make it a to-do.')); }
    const payload = {
      title: g('title'), summary: g('summary'), state: g('state'), notes: g('notes'), tags: fd.getAll('tag'),
      schedule: type === 'todo' ? undefined : dated ? { kind: g('kind'), at_date: g('at_date'), at_time: g('at_time'), end_date: g('end_date'), end_time: g('end_time'), tz: g('tz'), certainty: g('certainty') } : null,
      recurrence: type === 'todo' ? undefined : dated && g('unit') ? { unit: g('unit'), every: Number(g('every') || 1), until_date: g('until_date') } : null,
    };
    if (!d) payload.type = type;
    try {
      const res = d ? await api(`/api/items/${encodeURIComponent(id)}`, payload, 'PATCH') : await api('/api/items', payload);
      toast(d ? 'Saved' : `Created #${res.id}`); await load(); pane.set({ sel: String(res.id) }, { force: true, rerender: true });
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

// The Chain section (commitments only): the steps of the process this item is part of, in date order, with the
// chain's name; or, when it is in none, a way to chain it with another commitment (joining that one's chain).
function chainFold(id, chain) {
  const steps = chain?.steps ?? [];
  const pick = (sel, list) => `<select id="${sel}"><option value="">${sel === 'chainwith' ? 'Chain it with…' : 'Add a step…'}</option>${list.map(i =>
    `<option value="${h(i.id)}">${h(short(i.at_date))} · #${i.id} ${h(i.title)}${i.chain_id != null && i.chain_id !== chain?.id ? ` (${h(chainLabel(i.chain_id).name)})` : ''}</option>`).join('')}</select>`;
  const commitments = S.data.items.filter(i => i.at_date && String(i.id) !== String(id)).sort((a, b) => a.at_date.localeCompare(b.at_date));
  if (!chain) return `<details class="fold" data-fold="chain"><summary class="sec">Chain <span class="sub">none</span></summary>
      <section class="card list-card"><div class="lrow ladd">${pick('chainwith', commitments)}<button class="btn btn-sm" id="chainjoin">Chain</button></div></section>
    </details>`;
  const label = chainLabel(chain.id);
  return `<details class="fold" data-fold="chain"><summary class="sec">Chain <span class="sub">${h(label.name)} · ${steps.length} steps</span></summary>
      <section class="card list-card">
        <div class="lrow ladd">${label.tag ? tagDot(label.tag) : ''}<input id="chainname" value="${h(chain.name ?? '')}" maxlength="80" placeholder="${h(label.tag ? `${label.tag.label} chain` : 'Name this chain')}" title="The chain's name (empty: called after its main tag)"></div>
        ${steps.map(x => { const it = S.itemMap[x.id]; const me = String(x.id) === String(id);
          return `<div class="lrow${me ? ' cur' : ''}"><span class="ldate">${h(short(it?.at_date))}</span>
          ${me ? `<span class="ltext"><span class="sub">#${x.id}</span> <b>${h(x.title)}</b></span><button class="btn btn-ghost btn-sm" data-chainleave title="Take this item out of the chain">Leave</button>`
               : `<a href="#" class="ltext" data-open="${h(x.id)}"><span class="sub">#${x.id}</span> ${h(x.title)}</a>`}</div>`; }).join('')}
        <div class="lrow ladd">${pick('chainstep', commitments.filter(i => i.chain_id !== chain.id))}<button class="btn btn-sm" id="chainadd">Add</button></div>
      </section>
    </details>`;
}
