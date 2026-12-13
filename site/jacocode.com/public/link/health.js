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
function card(c, assistantsOnly) {
  const h = c.health, box = el('section', undefined, 'computer');
  const head = el('header'), title = el('h2', c.label);
  const worst = h?.recommendations.some(r => r.level === 'critical') ? 'critical' : h?.recommendations.some(r => r.level === 'warn') ? 'warn' : 'ok';
  head.append(title, el('span', c.online ? 'Connected' : 'Not connected', 'badge ' + (c.online ? 'ok' : 'warn')));
  box.append(head);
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
  const a = await fetch('/link/v1/assistants', { cache: 'no-store' }).then(x => x.ok ? x.json() : null).catch(() => null);
  const list = a?.assistants || [];
  $('none').hidden = !a || list.length > 0;
  $('assistants').replaceChildren(...list.map(x => { const li = el('li'), d = el('div'); d.append(el('strong', x.clientName), el('small', `used ${new Date(x.lastUsedAt * 1000).toLocaleDateString()}`)); li.append(d); return li; }));
}
load().catch(() => say('JACO Cloud does not answer. Reload the page.'));
setInterval(() => load().catch(() => {}), 60000);
