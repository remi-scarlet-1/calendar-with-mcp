// Details pane for Settings: a new MCP token (name -> the token, shown once, with ready-to-paste setup), or an
// existing one ('token:3': when it was made, revoke). Tokens are stored hashed: an old one can never be shown again.
import { $, h, I } from './util.js';
import { S, api, toast, render, short } from './core.js';
import { pane } from './pane.js';
import { frow } from './ui.js';

export const mcpUrl = () => `${location.origin}/mcp`;
export const copyButton = text => `<button type="button" class="btn btn-copy" data-copy="${h(text)}" title="Copy to the clipboard">${I.copy}<span>Copy</span></button>`;
// copy, and say so on the button for a moment
async function copy(b) {
  await navigator.clipboard.writeText(b.dataset.copy);
  b.classList.add('done'); b.innerHTML = `${I.check}<span>Copied</span>`;
  clearTimeout(b.t); b.t = setTimeout(() => { b.classList.remove('done'); b.innerHTML = `${I.copy}<span>Copy</span>`; }, 1400);
}
// when an agent last called with it ("Last used 14:05 today", "Never used yet"), in the browser's time
export const usedText = t => {
  if (!t.last_used_at) return 'Never used yet';
  const d = new Date(t.last_used_at), day = d.toLocaleDateString('sv');   // YYYY-MM-DD, local
  return `Last used ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} ${day === S.data.today ? 'today' : short(day)}`;
};
export const claudeLine = token => `claude mcp add --transport http calendar ${mcpUrl()} --header "Authorization: Bearer ${token}"`;
// one way to connect: what to paste, and a copy button for it
const setup = token => `<h4 class="sec">Connect an agent</h4>
  <section class="card setup">
    ${frow('Address', `<code>${h(mcpUrl())}</code>${copyButton(mcpUrl())}`)}
    ${frow('Header', `<code>Authorization: Bearer ${h(token)}</code>${copyButton(`Authorization: Bearer ${token}`)}`)}
    ${frow('Claude Code', `<code>${h(claudeLine(token))}</code>${copyButton(claudeLine(token))}`)}
  </section>`;

export async function renderToken(sel) {
  const isNew = typeof sel === 'object', id = isNew ? null : sel.slice(sel.indexOf(':') + 1);
  const t = isNew ? null : (await api('/api/tokens')).tokens.find(x => String(x.id) === id);
  if (isNew ? !pane.isNew(pane.sel, 'token') : pane.sel !== sel) return;   // a newer selection won while this one loaded
  const body = $('#pane-body');
  body.scrollTop = 0;
  if (!isNew && !t) { pane.deselect({ force: true }); return; }
  pane.title = { text: isNew ? 'New token' : t.name };
  pane.drawTitle(null);
  body.innerHTML = isNew
    ? `<form id="ed" class="ed" autocomplete="off"><section class="card">
        ${frow('Name', '<input class="ed-title" name="name" maxlength="40" placeholder="Which agent uses it, e.g. Claude Code laptop">')}</section>
        <p class="sub hint">The token is shown once, right after you create it. Agents with it can read everything and propose changes, which wait for you in Review.</p>
        <div class="ed-foot"><span class="err" id="err"></span><button class="btn btn-primary" type="submit" id="save" disabled>Create</button></div></form>`
    : `<section class="card">${frow('Created', h(short(t.created_at.slice(0, 10), true)))}${frow('Used', h(usedText(t).replace(/^(Last used|Never used yet)/, m => m === 'Last used' ? '' : 'Never').trim()))}${frow('Status', t.revoked_at ? `Revoked ${h(short(t.revoked_at.slice(0, 10), true))}` : 'Active')}</section>
       <p class="sub hint">${t.revoked_at ? 'Agents using it are refused.' : 'Only its fingerprint is stored, so it cannot be shown again. Lost it? Create a new one and revoke this one.'}</p>
       ${t.revoked_at ? '' : `<div class="ed-foot"><button type="button" class="btn bad" data-revoke>Revoke</button><span class="err" id="err"></span></div>`}
       ${t.revoked_at ? '' : setup('<your token>')}`;

  const ed = $('#ed');
  if (ed) {
    const name = ed.elements.name;
    name.focus();
    name.addEventListener('input', () => { $('#save').disabled = !name.value.trim(); });
    ed.onsubmit = async e => {
      e.preventDefault();
      try {
        const r = await api('/api/tokens', { name: name.value });
        delete ed.dataset.dirty;
        render();   // the list shows it
        pane.title = { text: r.name }; pane.drawTitle(null);
        body.innerHTML = `<div class="notice once"><div class="notice-text"><b>Copy your token now: it is not shown again.</b>
            <span><code class="secret">${h(r.token)}</code>${copyButton(r.token)}</span></div></div>${setup(r.token)}
          <p class="sub hint">Done copying? Pick another row or press Escape; the token disappears from this page.</p>`;
      } catch (err) { $('#err').textContent = err.message; toast(err.message); }
    };
  }
  body.onclick = async e => {
    const c = e.target.closest('[data-copy]');
    if (c) return copy(c);
    if (!e.target.closest('[data-revoke]')) return;
    if (!confirm(`Revoke “${t.name}”? Agents using it lose access at once.`)) return;
    try { await api(`/api/tokens/${t.id}/revoke`, {}); toast('Revoked'); render(); pane.refresh(); }
    catch (err) { $('#err').textContent = err.message; toast(err.message); }
  };
}
// the address's copy button above the list
document.addEventListener('click', async e => {
  const c = e.target.closest('#view [data-copy]'); if (!c) return;
  copy(c);
});
