const LINK = '/api/aura/workbench/link/';
const MCP = '/api/aura/workbench/mcp';
const PRESETS = ['editor', 'render', 'cloudflare-api'];
const LINK_STATES = {
  CONNECTED: 'Ansluten', CONNECTING: 'Ansluter…', RECONNECTING: 'Återansluter…',
  NOT_PAIRED: 'Inte parkopplad', DISCONNECTED: 'Frånkopplad', STOPPED: 'Avstängd lokalt',
  AWAITING_ACCOUNT_APPROVAL: 'Väntar på kontobekräftelse', REVOKED: 'Parkopplingen är återkallad',
  AUTH_REQUIRED: 'Parkoppla på nytt', PAIRING_EXPIRED: 'Parkopplingen löpte ut',
  PAIRING_ERROR: 'Parkopplingen misslyckades', PAIRING_RETRY: 'Försöker igen…',
};
const WAITING = new Set(['CONNECTING', 'RECONNECTING', 'AWAITING_ACCOUNT_APPROVAL', 'PAIRING_RETRY']);
const TRUSTED_LINK_ORIGINS = new Set([
  'https://jacocode.com', 'https://cloud.jacocode.com',
  'https://jaco-cloud-relay-validation.onrender.com', 'https://jaco-cloud-validation.onrender.com',
]);

export function approvalHref(value) {
  try {
    const url = new URL(value.approvalUrl);
    const code = url.searchParams.get('code');
    if (!TRUSTED_LINK_ORIGINS.has(url.origin) || url.username || url.password || url.hash ||
        url.pathname !== '/link/connect.html' || [...url.searchParams.keys()].join() !== 'code' ||
        !/^[A-Za-z0-9_-]{18,28}$/.test(code || '') || Date.parse(value.expiresAt) <= Date.now() ||
        !Number.isFinite(Date.parse(value.expiresAt))) return null;
    return url.href;
  } catch { return null; }
}

export function toolConnection(id, rows, observed) {
  if (!observed || !PRESETS.includes(id)) return { label: 'Status okänd', canStart: false };
  const entry = rows.find(row => row?.id === id);
  if (!entry) return { label: 'Inte konfigurerad', canStart: false };
  if (id === 'editor' ? entry.builtIn !== true || entry.transport !== 'stdio' :
    entry.catalogMatch !== true || entry.transport !== 'http') {
    return { label: 'Konfigurationen behöver granskas', canStart: false };
  }
  if (entry.agentAccess === 'off') return { label: 'Avstängd i JACO', canStart: false };
  if (id !== 'editor' && (entry.credentialConfigured !== true || /MCP_(?:AUTH|CREDENTIAL)_REQUIRED/.test(entry.error || ''))) {
    return { label: 'Behörighet behöver konfigureras', canStart: false };
  }
  if (entry.status === 'STARTING') return { label: 'Ansluter…', canStart: false };
  if (entry.status === 'READY' && Array.isArray(entry.tools) && entry.tools.length) {
    return { label: `${entry.tools.length} verktyg hittade`, canStart: false };
  }
  return { label: entry.status === 'FAILED' ? 'Anslutningen misslyckades' : 'Inte startad', canStart: true };
}

async function request(path, body) {
  const options = { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(20000) };
  if (body !== undefined) Object.assign(options, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const result = await fetch(path, options);
  const data = await result.json();
  if (!result.ok || data?.success !== true) throw Error('CONNECTION_UNCONFIRMED');
  return data;
}

export function initConnections(document) {
  const byId = id => document.getElementById(id);
  const launcher = byId('connectionsLauncher'), dialog = byId('connectionsDialog');
  if (!launcher || !dialog || typeof dialog.showModal !== 'function') return;
  const refresh = byId('connectionsRefresh'), linkStatus = byId('connectionsLinkStatus');
  const linkStart = byId('connectionsLinkStart'), approval = byId('connectionsLinkApproval');
  const notice = byId('connectionsNotice');
  const actions = new Map([...dialog.querySelectorAll('[data-connection-start]')].map(btn => [btn.dataset.connectionStart, btn]));
  let currentLink = null, snapshot = null, busy = false, reading = false, timer;
  function paint() {
    const state = currentLink?.state;
    linkStatus.textContent = LINK_STATES[state] || 'Status okänd';
    const href = state === 'AWAITING_ACCOUNT_APPROVAL' || state === 'PAIRING_RETRY' ? approvalHref(currentLink?.pairing) : null;
    approval.hidden = !href;
    if (href) approval.href = href; else approval.removeAttribute('href');
    linkStart.textContent = ['REVOKED', 'AUTH_REQUIRED', 'PAIRING_EXPIRED'].includes(state) ? 'Parkoppla på nytt' : 'Aktivera Link';
    linkStart.disabled = busy || reading || !Object.hasOwn(LINK_STATES, state || '') || WAITING.has(state) || state === 'CONNECTED';
    for (const [id, button] of actions) {
      const row = toolConnection(id, snapshot?.providers || [], !!snapshot);
      byId(button.getAttribute('aria-describedby')).textContent = row.label;
      button.disabled = busy || reading || !row.canStart;
    }
    refresh.disabled = busy || reading;
  }
  async function loadLink() {
    try { currentLink = await request(LINK + 'status'); }
    catch { currentLink = null; }
  }
  async function loadMcp() {
    try {
      const next = await request(MCP);
      snapshot = Array.isArray(next.providers) && Math.abs(Date.now() - Date.parse(next.observedAt)) < 60_000 ? next : null;
    } catch { snapshot = null; }
  }
  async function read(all) {
    if (reading || busy) return;
    reading = true; paint();
    try { await Promise.all([loadLink(), ...(all ? [loadMcp()] : [])]); }
    finally { reading = false; paint(); }
  }
  async function act(run) {
    if (busy || reading || !dialog.open) return;
    busy = true; notice.textContent = ''; paint();
    try { await run(); }
    catch { notice.textContent = 'Åtgärden kunde inte bekräftas. Kontrollera status innan du försöker igen.'; }
    finally { busy = false; paint(); }
  }
  launcher.addEventListener('click', () => {
    if (dialog.open) return;
    currentLink = null; snapshot = null; notice.textContent = '';
    dialog.showModal(); paint(); void read(true);
    timer = setInterval(() => { if (dialog.open) void read(false); }, 4000);
  });
  dialog.addEventListener('close', () => { clearInterval(timer); launcher.focus(); });
  refresh.addEventListener('click', () => void read(true));
  linkStart.addEventListener('click', () => void act(async () => {
    try { currentLink = await request(LINK + 'start', {}); }
    catch (error) { await loadLink(); throw error; }
    if (currentLink.state === 'AWAITING_ACCOUNT_APPROVAL') notice.textContent = 'Fortsätt med kontobekräftelsen. Link är inte anslutet än.';
    else if (currentLink.state === 'CONNECTING') notice.textContent = 'JACO väntar på att Link ska svara.';
  }));
  for (const [id, button] of actions) button.addEventListener('click', () => void act(async () => {
    await loadMcp();
    if (!toolConnection(id, snapshot?.providers || [], !!snapshot).canStart) return;
    try {
      const data = await request(MCP + '/start', { providerId: id });
      if (data.providerId !== id || !Array.isArray(data.tools)) throw Error('UNVERIFIED_TOOLS');
      notice.textContent = `${data.tools.length} verktyg hittade. Inget verktyg kördes.`;
    } finally { await loadMcp(); }
  }));
  paint();
}
