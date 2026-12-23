// Details pane for the reference rows of Tags & contacts: a tag, a contact or a glossary term (sel 'tag:Tax',
// 'contact:3', 'term:DMV'), or a blank one ({ kind }). The same cards, rows and save bar as the item editor; below
// the form, what the row is used by (items, waits, people, terms), each opening in the pane.
import { $, h, isDesktop, reachLinks } from './util.js';
import { S, api, load, toast, short } from './core.js';
import { pane } from './pane.js';
import { frow, segRadio, tagDot, refIcon, growField, growAll } from './ui.js';
import { historyCard, linesHtml, agentNotice } from './history.js';

const TABLE = { tag: 'tags', contact: 'contacts', term: 'glossary' };
const NOUN = { tag: 'tag', contact: 'contact', term: 'glossary term' };
// tag colours to pick from (and any other with the last swatch)
export const PALETTE = ['#0ea5e9', '#7dd3fc', '#2dd4bf', '#4ade80', '#facc15', '#fb923c', '#f87171', '#f472b6', '#a78bfa', '#a3a3a3'];
export const TAG_COLORS = ['#0ea5e9', '#fb923c', '#4ade80', '#a78bfa', '#f87171', '#facc15', '#2dd4bf', '#f472b6', '#7dd3fc', '#a3a3a3'];   // the order new tags take them in, as on the server (src/writes.js)
const CLOSED = ['done', 'dropped'];

// the items of a tag (open ones by date, to-dos after), the terms filed under it
const tagItems = label => S.data.items.filter(i => (i.tags ?? []).includes(label));
const byDate = (a, b) => (a.day ?? '9').localeCompare(b.day ?? '9') || (a.chain_id ?? 0) - (b.chain_id ?? 0) || (a.chain_pos ?? 0) - (b.chain_pos ?? 0) || a.id - b.id;
// a row of a list card that opens something in the pane
const itemRow = i => `<a class="lrow" href="#" data-open="${h(i.id)}"><span class="ldate">${i.day ? h(short(i.day)) : i.type === 'todo' ? 'To-do' : i.wait_id ? 'Waiting' : 'Later'}</span><span class="ltext">${h(i.title)}</span>${i.draft ? '<span class="mark-draft">Draft</span>' : ''}</a>`;
const refRow = (key, label, text) => `<a class="lrow" href="#" data-openref="${h(key)}"><span class="ldate">${label}</span><span class="ltext">${text}</span></a>`;
const listCard = (rows, empty) => `<section class="card list-card">${rows.join('') || `<div class="lrow"><span class="sub">${empty}</span></div>`}</section>`;

export async function renderRef(sel) {
  const isNew = typeof sel === 'object', kind = isNew ? sel.kind : sel.slice(0, sel.indexOf(':')), id = isNew ? null : sel.slice(sel.indexOf(':') + 1);
  const d = kind === 'contact' && !isNew ? await api(`/api/contacts/${encodeURIComponent(id)}`) : null;
  // an agent's changes to it that wait for review: the same purple box as on an item
  const pend = isNew ? [] : S.data.pending.filter(p => p.item_id == null && p.tbl === TABLE[kind] && String(p.row) === id);
  const pendCs = pend.length ? (await api('/api/reviews')).changes.filter(c => c.table === TABLE[kind] && c.row === id) : [];
  if (isNew ? !pane.isNew(pane.sel, kind) : pane.sel !== sel) return;   // a newer selection won while this one loaded
  const body = $('#pane-body');
  body.scrollTop = 0;
  const { title, form, below } = (kind === 'tag' ? tagForm : kind === 'contact' ? contactForm : termForm)(id, d);
  pane.title = { text: title };
  body.innerHTML = `${pend.length ? agentNotice(linesHtml(pendCs)) : ''}<form id="ed" class="ed" data-kind="${h(d?.kind ?? (kind === 'contact' ? 'person' : ''))}" autocomplete="off">${form}
      <div class="ed-foot">${isNew ? '' : '<button type="button" class="btn bad" data-refdel>Delete</button>'}<span class="err" id="err"></span><button class="btn btn-primary" type="submit" id="save">${isNew ? 'Create' : 'Save'}</button></div>
    </form>${isNew ? '' : below}`;
  pane.drawTitle(null);
  growAll(body);

  const ed = $('#ed');
  const showErr = err => { $('#err').textContent = err.message; toast(err.message); };
  const snap = () => JSON.stringify([...new FormData(ed).entries()]);
  const clean = snap(), was = Object.fromEntries(new FormData(ed));
  const first = ed.querySelector('input[name=label], input[name=name], input[name=term]');
  const dirty = () => { $('#save').disabled = isNew ? !first.value.trim() : snap() === clean; };
  ed.addEventListener('input', dirty); ed.addEventListener('change', dirty); dirty();
  ed.addEventListener('change', e => { if (e.target.name === 'kind') ed.dataset.kind = e.target.value; });
  if (isNew) first.focus();
  // the last swatch takes any colour from the browser's picker
  const pick = ed.querySelector('.sw-pick');
  pick?.addEventListener('input', () => { const r = pick.previousElementSibling; r.value = pick.value; r.checked = true; pick.parentElement.style.setProperty('--c', pick.value); dirty(); });

  ed.onsubmit = async e => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(ed));
    if (kind === 'contact' && b.kind === 'org') b.org_id = '';
    if (kind === 'tag' && !isNew && b.archived === was.archived) delete b.archived;   // only what was changed here: its status may have been set in the list
    try {
      const r = await api(`/api/ref/${TABLE[kind]}`, { ...b, original: id ?? undefined });
      toast(isNew ? `Added ${NOUN[kind]}` : 'Saved');
      await load();
      if (!isDesktop()) return pane.deselect({ force: true });        // a phone: back to the list, as with an item
      // a new row, or a renamed tag or term, is now known by its new key
      if (String(r.key) !== id) pane.set({ sel: `${kind}:${r.key}` }, { force: true }); else pane.refresh();
    } catch (err) { showErr(err); }
  };
  body.onclick = async e => {
    const t = e.target.closest('[data-open], [data-openref], [data-refdel], [data-showtag], [data-pacc], [data-prev]'); if (!t) return;
    e.preventDefault();
    if (t.dataset.pacc !== undefined || t.dataset.prev !== undefined) {
      try {
        if (t.dataset.pacc !== undefined) await api('/api/reviews/ok', { save_id: [...new Set(pend.map(p => p.save_id))] });
        else await api('/api/reviews/revert', { seqs: pend.map(p => p.seq) });
        toast(t.dataset.pacc !== undefined ? 'Accepted' : 'Reverted');
        await load();
        // reverting the agent's own insert took the row away
        if (kind === 'tag' ? S.tagMap[id] : kind === 'contact' ? S.data.contacts.some(c => String(c.id) === id) : S.data.glossary.some(g => g.term === id)) pane.refresh(); else pane.deselect({ force: true });
      } catch (err) { showErr(err); }
      return;
    }
    if (t.dataset.open) return pane.select(t.dataset.open);
    if (t.dataset.openref) return pane.select(t.dataset.openref);
    if (t.dataset.showtag) {   // the tag's items in Schedule or Todo: that tag as the only filter
      S.tags = new Set([id]); localStorage.tags = JSON.stringify([id]); S.f.q = '';
      return $(`#tabs [data-tab="${t.dataset.showtag}"]`).click();
    }
    if (!confirm(`Delete the ${NOUN[kind]} “${kind === 'contact' ? d.name : id}”? This cannot be undone here.`)) return;
    try {
      await api(`/api/ref/${TABLE[kind]}`, { original: id, delete: true });
      toast('Deleted'); pane.deselect({ force: true }); await load();
    } catch (err) { showErr(err); }
  };
}

function tagForm(label) {
  const t = label ? S.tagMap[label] : null, items = label ? tagItems(label) : [];
  const open = items.filter(i => !CLOSED.includes(i.state)).sort(byDate), done = items.filter(i => CLOSED.includes(i.state)).sort(byDate);
  const terms = label ? S.data.glossary.filter(g => g.tag === label) : [];
  const custom = t?.color && !PALETTE.includes(t.color.toLowerCase()) ? t.color : '';
  const sw = (v, cls, tip) => `<label class="sw ${cls}" style="--c:${v || 'transparent'}" title="${tip}"><input type="radio" name="color" value="${v}" ${(t?.color ?? '').toLowerCase() === v.toLowerCase() && (v || !t?.color) ? 'checked' : ''}></label>`;
  const swatches = `<div class="swatches" role="radiogroup">${sw('', 'none', 'No colour')}${PALETTE.map(c => sw(c, '', c)).join('')}
    <label class="sw custom" style="--c:${custom || 'transparent'}" title="Any colour"><input type="radio" name="color" value="${custom}" ${custom ? 'checked' : ''}><input type="color" class="sw-pick" value="${custom || '#888888'}" tabindex="-1"></label></div>`;
  return {
    title: t ? t.label : 'New tag',
    form: `<section class="card">
        ${frow('Label', `<input class="ed-title" name="label" value="${h(t?.label)}" required placeholder="Name of the tag">`)}
        ${frow('Summary', growField('summary', t?.summary, { cls: 'ed-summary', attrs: 'maxlength="200" placeholder="What it is about"' }))}
        ${frow('Colour', swatches)}
        ${frow('State', segRadio('archived', String(t?.archived ?? 0), [['0', 'Active'], ['1', 'Archived']]) + '<span class="sub">archived: kept on its items, gone from the pickers</span>')}
      </section>`,
    below: `<h4 class="sec">Items <span class="sub">${open.length} open${done.length ? ` · ${done.length} finished` : ''}</span><span class="grow"></span>
        ${items.some(i => i.type !== 'todo') ? '<button type="button" class="btn btn-sm btn-ghost" data-showtag="agenda" title="Schedule, filtered to this tag">Schedule →</button>' : ''}${items.some(i => i.type === 'todo') ? '<button type="button" class="btn btn-sm btn-ghost" data-showtag="todos" title="Todo, filtered to this tag">Todo →</button>' : ''}</h4>
      ${listCard(open.map(itemRow), 'No open items.')}
      ${done.length ? `<details class="fold"><summary class="sec">Finished <span class="sub">${done.length}</span></summary>${listCard(done.map(itemRow))}</details>` : ''}
      ${terms.length ? `<h4 class="sec">Glossary <span class="sub">${terms.length}</span></h4>${listCard(terms.map(g => refRow('term:' + g.term, `<b>${h(g.term)}</b>`, h(g.meaning))))}` : ''}
      <div class="ed-folds"><button type="button" class="btn-link" data-history="tag:${h(label)}">All changes to this tag in Changes →</button></div>`,
  };
}

function contactForm(id, c) {
  const orgs = S.data.contacts.filter(o => o.kind === 'org' && String(o.id) !== id);
  const w = c?.waiting_on_them ?? [], t = S.data.today;
  return {
    title: c ? c.name : 'New contact',
    form: `<section class="card">
        ${frow('Kind', segRadio('kind', c?.kind ?? 'person', [['person', 'Person', refIcon('person', true)], ['org', 'Organisation', refIcon('org', true)]]))}
        ${frow('Name', `<input class="ed-title" name="name" value="${h(c?.name)}" required placeholder="Who">`)}
        ${frow('Summary', `${growField('summary', c?.summary, { cls: 'ed-summary', attrs: 'maxlength="200" placeholder="Who they are to you, a phone number"' })}${c?.summary ? `<span class="reaches">${reachLinks(c.summary)}</span>` : ''}`)}
        ${frow('Works at', `<select name="org_id"><option value="">—</option>${orgs.map(o => `<option value="${o.id}" ${o.id === c?.org_id ? 'selected' : ''}>${h(o.name)}</option>`).join('')}</select>`, 'only-person')}
      </section>`,
    below: c ? `<h4 class="sec">Waiting on them <span class="sub">${w.length}</span></h4>
      ${listCard(w.map(i => { const due = i.waiting.follow_up_on <= t; return `<a class="lrow" href="#" data-open="${h(i.id)}"><span class="ldate${due ? ' fu-due' : ''}" title="Follow up">${h(short(i.waiting.follow_up_on))}</span><span class="ltext">${h(i.title)}</span></a>`; }), 'Nothing waits on them.')}
      ${c.kind === 'org' ? `<h4 class="sec">People <span class="sub">${c.members.length}</span></h4>${listCard(c.members.map(m => refRow('contact:' + m.id, refIcon('person', true), `<b>${h(m.name)}</b>${m.summary ? ` <span class="sub">${h(m.summary)}</span>` : ''}`)), 'No one here yet. Set a person’s “Works at” to this organisation.')}` : ''}
      ${c.org ? `<h4 class="sec">Works at</h4>${listCard([refRow('contact:' + c.org.id, refIcon('org', true), `<b>${h(c.org.name)}</b>`)])}` : ''}
      ${c.earlier_waits.length ? `<h4 class="sec">Earlier waits <span class="sub">${c.earlier_waits.length}</span></h4>${listCard(c.earlier_waits.map(x => `<div class="lrow"><span class="ldate">${h(short(x.since))}</span><span class="ltext">${h(x.item)} <span class="sub">until ${h(short(x.ended_on))}</span></span></div>`))}` : ''}
      <div class="ed-folds"><details class="fold" open><summary class="sec">Recent changes <span class="sub">${new Set(c.changes.map(x => x.save)).size}</span></summary>${historyCard(c.changes, 'contact:' + id)}</details></div>` : '',
  };
}

function termForm(term) {
  const g = term ? S.data.glossary.find(x => x.term === term) : null;
  return {
    title: g ? g.term : 'New glossary term',
    form: `<section class="card">
        ${frow('Term', `<input class="ed-title" name="term" value="${h(g?.term)}" required maxlength="40" placeholder="Abbreviation or word">`)}
        ${frow('Meaning', growField('meaning', g?.meaning, { cls: 'ed-summary', attrs: 'required placeholder="What it stands for (search finds both)"' }))}
        ${frow('Tag', `<select name="tag"><option value="">—</option>${S.data.tags.filter(t => !t.archived || t.label === g?.tag).map(t => `<option ${t.label === g?.tag ? 'selected' : ''}>${h(t.label)}</option>`).join('')}</select>`)}
      </section>`,
    below: `${g?.tag ? `<h4 class="sec">Filed under</h4>${listCard([refRow('tag:' + g.tag, 'Tag', `${tagDot(S.tagMap[g.tag])} <b>${h(g.tag)}</b>`)])}` : ''}
      <div class="ed-folds"><button type="button" class="btn-link" data-history="term:${h(term)}">All changes to this term in Changes →</button></div>`,
  };
}
