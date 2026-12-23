// Settings: alerts on this device (alerts.js), and the keys agents use to reach this calendar (MCP bearer tokens). The same list as the other tabs; a row
// opens in the details pane (tokens.js) to copy the setup or revoke it, New token creates one (shown once).
// Above the list: the alerts and the address agents connect to.
import { h } from '../util.js';
import { api, short } from '../core.js';
import { wordsOk, noMatch } from '../filters.js';
import { listTable, refIcon, stIcon } from '../ui.js';
import { alertsCard } from '../alerts.js';
import { mcpUrl, copyButton, usedText, claudeLine } from '../tokens.js';

export async function settings() {
  const [{ tokens }, alerts] = await Promise.all([api('/api/tokens'), alertsCard()]);
  const rows = tokens.filter(t => wordsOk(t.name)).map(t => ({
    cls: t.revoked_at ? 'past' : '',
    attrs: ` data-id="token:${t.id}"`,
    cells: `<td class="c-kind">${refIcon('token')}</td>
      <td class="what"><span class="ttl">${h(t.name)}</span><div class="sub">${t.revoked_at ? `Revoked ${short(t.revoked_at.slice(0, 10))}` : usedText(t)}</div></td>
      <td class="c-created">${short(t.created_at.slice(0, 10))}</td>
      <td class="c-status"><span class="stpill st-${t.revoked_at ? 'dropped' : 'open'}">${stIcon(t.revoked_at ? 'dropped' : 'open')}<span>${t.revoked_at ? 'Revoked' : 'Active'}</span></span></td>`,
  }));
  const active = tokens.filter(t => !t.revoked_at).length;
  return listTable({
    cols: 'tokens', cls: 'tokens', groups: [{ label: `Agent access · ${active} active`, rows }], labelled: true,
    lead: `${alerts}<div class="connect">
      <span class="flabel">Claude Code</span><code>${h(claudeLine('<token>'))}</code>${copyButton(claudeLine('<token>'))}
      <span class="flabel">MCP address</span><code>${h(mcpUrl())}</code>${copyButton(mcpUrl())}
      <span class="sub">Create a token with New token and substitute it for <code>&lt;token&gt;</code>. Other agents: the address plus the header <code>Authorization: Bearer &lt;token&gt;</code>.</span></div>`,
    empty: noMatch('No tokens yet. Create one with New token, then add it to your agent.'),
    head: '<th colspan="2">Token</th><th class="c-created">Created</th><th class="c-status">Status</th>',
  });
}
