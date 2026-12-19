import { assessReadiness } from '/link/readiness.mjs';
// Computers and Computer Health. The report comes from the computer over its own JACO Link connection; this page only reads it.
const $ = id => document.getElementById(id);
const say = (text, href, label) => {
  $('account').textContent = text;
  if (href) { const a = document.createElement('a'); a.href = href; a.textContent = label; $('account').append(' ', a); }
};
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
const ago = iso => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : new Date(iso).toLocaleDateString();
};
const level = (pct, warn, crit) => pct === null ? '' : pct >= crit ? 'critical' : pct >= warn ? 'warn' : '';
function meter(label, pct, detail, warn, crit) {
  const box = el('div', undefined, 'meter'), bar = el('div', undefined, 'bar ' + level(pct, warn, crit)), fill = el('span');
  fill.style.width = (pct ?? 0) + '%'; bar.append(fill);
  box.append(el('strong', label), bar, el('small', pct === null ? 'Not available on this computer' : detail));
  return box;
}
async function post(path, body) {
  const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || 'FAILED');
}
// Rename and remove are asked for on the page itself, with no pop-up window, and always name the computer.
function manage(c) {
  const row = el('div', undefined, 'manage'), note = el('small', '', 'manage-note');
  const rename = el('button', 'Rename'), remove = el('button', 'Remove');
  rename.type = remove.type = 'button'; rename.className = remove.className = 'secondary';
  rename.onclick = () => {
    const input = el('input'), save = el('button', 'Save');
    input.value = c.label; input.maxLength = 60; input.setAttribute('aria-label', 'Computer name'); save.type = 'button'; save.className = 'secondary';
    save.onclick = async () => { try { await post('/link/v1/rename', { deviceId: c.deviceId, name: input.value }); await load(); } catch { note.textContent = 'Could not rename. Try again.'; } };
    row.replaceChildren(input, save); input.focus();
  };
  remove.onclick = () => {
    const confirm = el('button', `Remove ${c.label}`), cancel = el('button', 'Cancel');
    confirm.type = cancel.type = 'button'; confirm.className = 'secondary danger'; cancel.className = 'secondary';
    note.textContent = c.online ? 'This computer is connected now. Removing it disconnects it, and it has to be paired again.' : 'This pairing is removed. If it was the same computer, nothing else changes.';
    confirm.onclick = async () => { try { await post('/link/v1/revoke', { deviceId: c.deviceId }); await load(); } catch { note.textContent = 'Could not remove. Try again.'; } };
    cancel.onclick = () => load().catch(() => {});
    row.replaceChildren(confirm, cancel);
  };
  row.append(rename, remove);
  const box = el('div'); box.append(row, note); return box;
}
function card(c, assistantsOnly) {
  const h = c.health, box = el('section', undefined, 'computer');
  const head = el('header'), title = el('h2', c.label);
  const worst = h?.recommendations.some(r => r.level === 'critical') ? 'critical' : h?.recommendations.some(r => r.level === 'warn') ? 'warn' : 'ok';
  head.append(title, el('span', c.online ? 'Connected' : 'Not connected', 'badge ' + (c.online ? 'ok' : 'warn')));
  box.append(head);
  if (c.possibleDuplicate) box.append(el('p', 'This looks like an old pairing of a computer that is connected again under another entry. If so, remove it.', 'stale'));
  box.append(manage(c));
  if (!h) { box.append(el('p', 'This computer has not sent a health report yet. Update JACO on it (jaco-lite update) and keep it running for a few minutes.')); return box; }
  if (c.stale) box.append(el('p', `Last report ${ago(h.collectedAt)}. ${c.online ? 'A new one is due.' : 'The numbers below may be out of date.'}`, 'stale'));
  else box.append(el('small', `${h.computer.name} · ${h.computer.platform} ${h.computer.arch} · Node.js ${h.computer.node} · reported ${ago(h.collectedAt)}`));
  const meters = el('div', undefined, 'meters');
  meters.append(
    meter('Memory', h.memory.usedPct, `${Math.round(h.memory.usedPct)}% used, ${Math.round(h.memory.freeMb)} MB free`, 80, 90),
    meter('Disk', h.disk.usedPct, `${Math.round(h.disk.usedPct)}% used, ${h.disk.freeGb?.toFixed(1)} GB free`, 85, 95),
    meter('Processor', h.cpu.loadPct, `${Math.round(h.cpu.loadPct)}% busy, ${h.cpu.cores} cores`, 80, 90));
  const net = el('div', undefined, 'meter');
  net.append(el('strong', 'Internet'), el('span', h.internet.ok ? 'Reachable' : 'Not reachable', 'badge ' + (h.internet.ok ? 'ok' : 'critical')), el('small', h.internet.latencyMs === null ? '' : `${Math.round(h.internet.latencyMs)} ms to jacocode.com`));
  meters.append(net); box.append(meters);
  box.append(el('h3', 'AI clients on this computer'));
  const clients = el('ul');
  for (const client of h.clients) { const li = el('li'); li.append(el('span', client.name), el('span', client.connected ? 'Set up' : 'Installed, not set up', 'badge ' + (client.connected ? 'ok' : 'warn'))); clients.append(li); }
  if (!h.clients.length) clients.append(el('li', 'None found. Run jaco-lite connect on the computer.'));
  box.append(clients);
  if (h.topProcesses?.length) {
    box.append(el('h3', 'Largest processes by memory'));
    const procs = el('ul');
    for (const proc of h.topProcesses) { const li = el('li'); li.append(el('span', `${proc.name} (pid ${proc.pid})`), el('span', `${Math.round(proc.ramMb)} MB${proc.protected ? ' · protected' : ''}`, 'badge ' + (proc.protected ? 'warn' : 'ok'))); procs.append(li); }
    box.append(procs);
  }
  box.append(el('h3', 'What JACO recommends'));
  const recs = el('ul', undefined, 'recs');
  for (const r of h.recommendations) { const li = el('li'); li.append(el('strong', r.title), el('small', r.detail)); recs.append(li); }
  box.append(recs);
  if (h.pending.length) {
    box.append(el('h3', 'Suggested by your chats, waiting for you'));
    const list = el('ul');
    for (const p of h.pending) { const li = el('li'); li.append(el('span', `${p.from}: ${p.action}. ${p.reason}`)); list.append(li); }
    box.append(list);
  }
  box.append(el('p', 'To run a fix, open JACO on this computer and choose Computer Health, then Run.'));
  return box;
}
// Readiness: what this account needs, from the same reports shown below. The score counts ready checks only.
function renderReadiness(r) {
  const box = $('readiness');
  const head = el('div', undefined, 'score');
  const title = el('h2', 'Readiness'); title.id = 'readiness-title';
  head.append(el('strong', `${r.ready}/${r.total}`), el('span', r.unknown ? `checks ready, ${r.unknown} not reported` : 'checks ready'));
  const track = el('div', undefined, 'track'), fill = el('span');
  fill.style.width = (r.total ? Math.round(100 * r.ready / r.total) : 0) + '%'; track.append(fill);
  const parts = [title, head, track];
  if (r.next) { const next = el('p', undefined, 'next'); next.append(el('strong', 'Next: '), document.createTextNode(r.next.need)); parts.push(next); }
  const list = el('ol');
  for (const c of r.checks) {
    const li = el('li'), body = el('div', undefined, 'body');
    body.append(el('strong', c.title));
    if (c.need && c.state !== 'ready') body.append(el('span', c.need));
    if (c.items.length) body.append(el('small', c.items.join(' · ')));
    li.append(el('span', { ready: 'READY', needed: 'NEEDED', unknown: 'NOT REPORTED' }[c.state], 'state ' + c.state), body);
    list.append(li);
  }
  parts.push(list);
  box.replaceChildren(...parts); box.hidden = false;
}
async function load() {
  const r = await fetch('/link/v1/health', { cache: 'no-store' });
  if (r.status === 401) return say('Sign in to see your computers.', '/auth/google?next=' + encodeURIComponent('/link/health.html'), 'Sign in with Google');
  if (r.status === 403) return say('JACO Cloud is in private preview and your account does not have access yet.');
  if (r.status === 503) return say('JACO Link is not turned on yet.');
  if (!r.ok) throw Error();
  const { computers } = await r.json();
  const online = computers.filter(c => c.online).length;
  say(computers.length ? `${online} of ${computers.length} computer${computers.length === 1 ? '' : 's'} connected.` : 'No computer is connected to this account. Open JACO on the computer, then Devices and JACO Link.');
  $('computers').replaceChildren(...computers.map(card));
  const read = url => fetch(url, { cache: 'no-store' }).then(x => x.ok ? x.json() : null).catch(() => null);
  const [a, latest, usage] = await Promise.all([read('/link/v1/assistants'), read('/download/latest.json'), read('/link/v1/usage')]);
  renderReadiness(assessReadiness({ computers, assistants: a ? a.assistants || [] : null,
    latestVersion: String(latest?.version || ''), ownerQuota: usage?.exempt === true }));
  const list = a?.assistants || [];
  $('none').hidden = !a || list.length > 0;
  $('assistants').replaceChildren(...list.map(x => { const li = el('li'), d = el('div'); d.append(el('strong', x.clientName), el('small', `used ${new Date(x.lastUsedAt * 1000).toLocaleDateString()}`)); li.append(d); return li; }));
}
load().catch(() => say('JACO Cloud does not answer. Reload the page.'));
setInterval(() => load().catch(() => {}), 60000);
