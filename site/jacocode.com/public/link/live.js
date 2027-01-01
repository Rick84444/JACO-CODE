// The live page: one connection to the computer, one reading every few seconds, and nothing read while the page is hidden.
import { conversation, goalOrder, goalTree, headline, newLines, noteFor, programs, canCloseProgram } from './live-view.mjs';
const $ = id => document.getElementById(id);
const sv = /^sv\b/i.test(navigator.language || '');
const t = (swedish, english) => sv ? swedish : english;
if (sv) {
  document.documentElement.lang = 'sv';
  for (const el of document.querySelectorAll('[data-sv]')) el.textContent = el.dataset.sv;
  for (const el of document.querySelectorAll('[data-sv-label]')) el.setAttribute('aria-label', el.dataset.svLabel);
}
const LIVE_MS = 3000, SLOW_MS = 20_000, POINTS = 60;
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
const clock = at => new Date(at).toLocaleTimeString(sv ? 'sv-SE' : undefined, { hour: '2-digit', minute: '2-digit' });
const waiting = new Map(), seen = new Map(), history = { cpu: [], mem: [] };
let aura = [], drawn = '', asked = null;
let socket = null, target = null, watching = false, have = null, liveSupported = true, stopped = false, plans = [], notes = [], talk = [], opened = new Set(), touched = new Set();

function call(method, path, body, timeout = 20_000) {
  if (socket?.readyState !== WebSocket.OPEN || !target) return Promise.reject(Error('PC_OFFLINE'));
  const id = crypto.randomUUID(), at = target;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(Error('TIMEOUT')); }, timeout);
    waiting.set(id, { resolve: value => at === target ? resolve(value) : reject(Error('OTHER_COMPUTER')), reject, timer });
    socket.send(JSON.stringify({ type: 'rpc', id, target: at, method, path, ...(body ? { body } : {}) }));
  });
}
function connect() {
  const url = new URL('/link/ws?role=phone', location.href); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(url);
  socket.addEventListener('open', () => { void readHosts(); });
  socket.addEventListener('message', event => {
    let m; try { m = JSON.parse(event.data); } catch { return; }
    const w = m.type === 'rpc_result' && waiting.get(m.id); if (!w) return;
    waiting.delete(m.id); clearTimeout(w.timer);
    if (m.status >= 200 && m.status < 300) w.resolve(m.body);
    else w.reject(Object.assign(Error(m.body?.error || 'HTTP_' + m.status), { words: m.body?.message, status: m.status }));
  });
  socket.addEventListener('close', () => {
    for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(Error('CONNECTION_LOST')); } waiting.clear();
    say(t('Tappade kontakten. Försöker igen…', 'Lost the connection. Trying again…')); setTimeout(connect, 5000);
  });
}
const say = text => { if ($('state').textContent !== text) $('state').textContent = text; };

async function readHosts() {
  let r; try { r = await fetch('/link/v1/hosts', { cache: 'no-store' }); } catch { return; }
  if (!r.ok) return gate(r.status);
  const { hosts = [] } = await r.json(), online = hosts.filter(h => h.online);
  if (!hosts.length) { gate(0); return; }
  $('gate').hidden = true; $('live').hidden = false;
  if (!online.some(h => h.deviceId === target)) { choose(online[0]?.deviceId || null); }
  $('pick').hidden = online.length < 2;
  $('host').replaceChildren(...online.map(h => { const o = el('option', h.label || t('Windows-dator', 'Windows computer')); o.value = h.deviceId; o.selected = h.deviceId === target; return o; }));
  $('pc').textContent = hosts.find(h => h.deviceId === target)?.label || hosts[0].label || t('Din dator', 'Your computer');
  if (!target) say(t('Datorn är inte igång. Starta JACO på den.', 'The computer is not running. Start JACO on it.'));
}
function choose(id) {
  if (id === target) return;
  // A question about one computer must never be answered on another.
  asked = null; if ($('ask').open) $('ask').close();
  target = id; have = null; liveSupported = true; plans = []; notes = []; talk = []; aura = []; drawn = ''; seen.clear(); history.cpu = []; history.mem = [];
  $('run').replaceChildren(); $('goals').replaceChildren(); $('talk').replaceChildren(); $('programs').replaceChildren(); stopWatching(); void slow(); void live();
}
function gate(status) {
  $('live').hidden = true; $('gate').hidden = false;
  const go = $('gate-go'); go.hidden = false;
  if (status === 401) $('gate-text').textContent = t('Logga in, så ser du vad som händer på den.', 'Sign in to see what happens on it.');
  else if (status === 403) $('gate-text').textContent = t('Ditt konto har inte tillgång än. Byt konto om du har ett annat.', 'Your account does not have access yet. Switch account if you have another.');
  else if (status === 0) { $('gate-text').textContent = t('Ingen dator är kopplad än.', 'No computer is connected yet.'); go.textContent = t('Kom igång', 'Get started'); go.href = '/link/install.html'; }
  else { $('gate-text').textContent = t('JACO Link svarar inte just nu. Sidan försöker igen.', 'JACO Link does not answer right now. This page tries again.'); go.hidden = true; }
  return status;
}

function draw(id, values) {
  const c = $(id), ratio = Math.min(2, devicePixelRatio || 1), w = c.clientWidth * ratio, h = c.clientHeight * ratio;
  if (!w) return; c.width = w; c.height = h;
  const g = c.getContext('2d'), x = i => (i + POINTS - values.length) * w / (POINTS - 1), y = v => h - 2 * ratio - v / 100 * (h - 4 * ratio);
  if (values.length < 2) return;
  g.beginPath(); values.forEach((v, i) => i ? g.lineTo(x(i), y(v)) : g.moveTo(x(0), y(v)));
  g.strokeStyle = '#62b8f5'; g.lineWidth = 2 * ratio; g.lineJoin = 'round'; g.stroke();
  g.lineTo(x(values.length - 1), h); g.lineTo(x(0), h); g.closePath(); g.fillStyle = '#62b8f522'; g.fill();
}
const push = (list, value) => { if (Number.isFinite(value)) { list.push(value); if (list.length > POINTS) list.shift(); } };
const pct = value => Number.isFinite(value) ? Math.round(value) + ' %' : '–';
function showLoad(load) {
  push(history.cpu, load.cpuPct); push(history.mem, load.memoryUsedPct);
  $('cpu').textContent = pct(load.cpuPct); $('mem').textContent = pct(load.memoryUsedPct);
  draw('cpu-line', history.cpu); draw('mem-line', history.mem);
}
function line(at, text, state) {
  const box = $('run'), low = box.scrollHeight - box.scrollTop - box.clientHeight < 40, p = el('p', undefined, state), time = el('time', clock(at));
  p.append(time, el('span', text)); box.append(p); while (box.children.length > 200) box.firstChild.remove();
  if (low) box.scrollTop = box.scrollHeight;
}

const REASONS = {
  CREDENTIAL_WINDOW_OPEN: ['En lösenordshanterare är öppen, så skärmen är dold.', 'A password manager is open, so the screen is hidden.'],
  SCREEN_IMAGES_NOT_ALLOWED: ['Skärmbilder är avstängda på datorn. Slå på dem i JACO.', 'Screen pictures are turned off on the computer. Turn them on in JACO.'],
  WORKSPACE_TOOLS_OFF: ['Datorns verktyg är avstängda. Öppna Enheter och JACO Link på datorn.', 'The computer’s tools are off. Open Devices and JACO Link on the computer.'],
  WINDOWS_NOT_READABLE: ['Datorn kan inte läsa vilka fönster som är öppna, så skärmen är dold.', 'The computer cannot read which windows are open, so the screen is hidden.'],
};
function stopWatching(reason) {
  watching = false; have = null; $('screen').hidden = true; $('screen').removeAttribute('src'); $('off').hidden = false; $('shown').hidden = true; $('watch').disabled = false;
  $('watch').textContent = t('Visa skärmen', 'Show the screen');
  if (reason) $('why').textContent = reason;
}
function showScreen(s) {
  if (!watching || !s) return;
  if (s.state === 'LIVE') {
    have = s.sha256; $('screen').src = `data:image/png;base64,${s.data}`; $('screen').width = s.width; $('screen').height = s.height;
    $('screen').alt = t('Datorns skärm just nu', 'The computer’s screen right now'); $('screen').hidden = false; $('off').hidden = true; $('shown').hidden = false;
  }
  if (s.at) $('shown-at').textContent = t('Skärmen ', 'The screen at ') + new Date(s.at).toLocaleTimeString(sv ? 'sv-SE' : undefined);
  if (s.state === 'HIDDEN') { have = null; $('screen').hidden = true; $('screen').removeAttribute('src'); $('off').hidden = false; $('why').textContent = (REASONS[s.reason] || REASONS.WINDOWS_NOT_READABLE)[sv ? 0 : 1]; }
  if (s.state === 'OFF') stopWatching(REASONS[s.reason]?.[sv ? 0 : 1] || t('Skärmströmmen är inte igång på datorn just nu.', 'The screen stream is not running on the computer right now.'));
}

let liveBusy = false;
async function live() {
  if (liveBusy || !target || document.hidden || !liveSupported) return;
  liveBusy = true;
  try {
    const d = await call('POST', '/api/aura/workbench/link/live', { image: watching, ...(have ? { have } : {}) });
    say(t('Ansluten. Uppdateras hela tiden.', 'Connected. Updating all the time.'));
    showLoad(d.load); for (const l of newLines(seen, d.done)) line(l.at || d.at, l.text, l.state);
    if (JSON.stringify(d.team?.talk) !== JSON.stringify(talk)) { talk = d.team?.talk || []; showTalk(); }
    showScreen(d.screen);
  } catch (e) {
    // An older JACO on the computer does not know this reading. The rest of the page still works.
    if (['REMOTE_CALL_NOT_PERMITTED', 'HTTP_404'].includes(e.message) || e.status === 404) {
      liveSupported = false; $('watch').disabled = true; $('why').textContent = t('Skärmen och händelserna kräver nästa version av JACO på datorn.', 'The screen and the events need the next version of JACO on the computer.');
      say(t('Ansluten. Uppdatera JACO på datorn för hela livebilden.', 'Connected. Update JACO on the computer for the full live view.'));
    } else if (e.message === 'QUOTA_EXCEEDED') { stopped = true; say(e.words || t('Kontots anrop är slut.', 'Your account has no calls left.')); }
    else if (!['PC_OFFLINE', 'CONNECTION_LOST', 'OTHER_COMPUTER'].includes(e.message)) say(t('Datorn svarar långsamt…', 'The computer answers slowly…'));
  } finally { liveBusy = false; }
}

function stepNode(step, path) {
  const d = el('details'), s = el('summary'), id = path + '/' + step.key;
  d.className = step.status === 'VERIFIED' ? 'ok' : step.status === 'FAILED' ? 'bad' : ['RUNNING', 'DISPATCHED'].includes(step.status) ? 'on' : '';
  s.append(el('span', step.title), el('small', step.words)); d.append(s);
  if (step.failure || (step.detail && step.detail !== step.title)) d.append(el('p', step.failure || step.detail));
  for (const child of step.children) d.append(stepNode(child, id));
  if (d.children.length === 1) d.classList.add('leaf');
  d.open = opened.has(id); d.addEventListener('toggle', () => { touched.add(id); d.open ? opened.add(id) : opened.delete(id); });
  return d;
}
function showGoals() {
  const box = $('goals'); if (!plans.length) { box.replaceChildren(el('p', t('Inget mål just nu.', 'No goal right now.'))); return; }
  const shown = goalOrder(plans).slice(0, 6).map((p, i) => {
    const id = 'goal/' + p.id, steps = goalTree(p);
    if (i === 0 && !touched.has(id)) opened.add(id);
    const d = el('details'), s = el('summary'), done = p.progress?.done || 0, total = p.progress?.total || 0;
    s.append(el('span', headline(p.intuition || p.objective || p.title, 120)), el('small', t(`${done} av ${total} delmål klara`, `${done} of ${total} subgoals done`)));
    d.append(s, ...steps.map(step => stepNode(step, id))); d.className = p.status === 'VERIFIED' ? 'ok' : p.status === 'FAILED' ? 'bad' : 'on';
    d.open = opened.has(id); d.addEventListener('toggle', () => { touched.add(id); d.open ? opened.add(id) : opened.delete(id); });
    return d;
  });
  // The goal being worked on stands alone; the others are one press away.
  const older = el('details', undefined, 'older'); older.append(el('summary', t('Fler mål', 'More goals')), ...shown.slice(1));
  older.open = opened.has('older'); older.addEventListener('toggle', event => { if (event.target === older) older.open ? opened.add('older') : opened.delete('older'); });
  box.replaceChildren(shown[0], ...shown.length > 1 ? [older] : []);
}
function bubble(m) {
  const li = el('li', undefined, m.mine ? 'mine' : ''), head = el('div'), who = el('span');
  who.append(el('b', m.mine ? t('Du', 'You') : m.from), m.to?.length ? t(' till ', ' to ') + m.to.join(', ') : ''); head.append(who, el('time', clock(m.at))); li.append(head);
  if (m.text && m.text !== m.title && !m.whole) { const d = el('details'); d.dataset.id = m.id; d.append(el('summary', m.title), el('p', m.text)); li.append(d); } else li.append(el('p', m.whole ? m.text : m.title));
  if (m.on) li.append(el('em', t('Jobbar med: ', 'Working on: ') + m.on));
  return li;
}
function showTalk(follow = false) {
  const list = $('talk'), rows = [...conversation({ talk, notes, goals: plans }), ...aura].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const key = JSON.stringify(rows); if (key === drawn) return; drawn = key;
  const open = new Set([...list.querySelectorAll('details[open]')].map(d => d.dataset.id)), low = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  list.replaceChildren(...rows.length ? rows.map(bubble) : [el('li', t('Skriv till Aura, eller till agenterna.', 'Write to Aura, or to the agents.'))]);
  for (const d of list.querySelectorAll('details')) d.open = open.has(d.dataset.id);
  if (low || follow) list.scrollTop = list.scrollHeight;
}
async function send(event) {
  event.preventDefault();
  const words = $('words').value.trim(), to = document.querySelector('input[name=to]:checked').value; if (!words || $('send').disabled) return;
  $('send').disabled = true;
  try {
    if (to === 'aura') {
      aura.push({ id: crypto.randomUUID(), at: new Date().toISOString(), mine: true, whole: true, to: ['Aura'], text: words }); $('words').value = ''; showTalk(true);
      $('sent').textContent = t('Aura skriver…', 'Aura is writing…');
      const r = await call('POST', '/api/aura/chat', { message: words, interactionMode: 'question', selectedProvider: 'seer', connectedSession: { id: crypto.randomUUID(), source: 'JACO Live' }, messagesHistory: [], ragContext: [] }, 275_000);
      aura.push({ id: crypto.randomUUID(), at: new Date().toISOString(), whole: true, from: 'Aura', to: [], text: r.reply || r.text || t('Aura svarade inte.', 'Aura did not answer.') });
      $('sent').textContent = '';
    } else {
      const r = await call('POST', '/api/aura/workbench/link/memory/write', { text: noteFor(to, words), kind: 'note', chat: 'Rick', goalId: '', to: to === 'alla' ? ['Claude', 'ChatGPT', 'Meta Muse'] : [to] });
      if (r.entry) notes = [...notes, r.entry]; $('words').value = '';
      $('sent').textContent = t('Skickat. Agenterna läser det nästa gång de startar.', 'Sent. The agents read it the next time they start.');
    }
  } catch (e) {
    $('sent').textContent = e.message === 'AURA_PLAN_SELECTION_CHANGED' ? t('Aura har ingen modell vald. Öppna Modellanslutningar i JACO på datorn, välj ChatGPT och Använd i Auras chatt.', 'Aura has no model selected. Open Model connections in JACO on the computer, choose ChatGPT and Use for Aura chat.')
      : ['TIMEOUT', 'CONNECTION_LOST'].includes(e.message) ? t('Svaret kom inte fram. Det kan ändå ha nått datorn.', 'The answer did not arrive. The message may still have reached the computer.')
      : t('Meddelandet skickades inte: ', 'The message was not sent: ') + (e.words || e.message);
  } finally { $('send').disabled = false; showTalk(true); }
}
function showPrograms(health, processes, complete) {
  const list = programs(processes), top = Math.max(1, ...list.map(p => p.ramMb)), closable = list.filter(canCloseProgram);
  if (!history.mem.length || !liveSupported) { $('mem').textContent = pct(health?.memory?.usedPct); $('cpu').textContent = pct(health?.cpu?.loadPct); }
  if (health?.disk) { $('disk').textContent = Math.round(health.disk.freeGb) + ' GB'; $('disk-note').textContent = health.disk.usedPct >= 90 ? t('Snart full', 'Almost full') : ''; }
  $('advice').textContent = health?.memory?.usedPct >= 80 && closable[0]
    ? t(`Minnet är nästan fullt. ${closable[0].name} använder mest av det du kan stänga.`, `Memory is almost full. ${closable[0].name} uses the most of what you can close.`)
    : health?.memory?.usedPct >= 80 ? t('Minnet är nästan fullt.', 'Memory is almost full.') : t('Minnet räcker. Du behöver inte stänga något.', 'There is enough memory. You do not need to close anything.');
  const rows = list.map(p => {
    const li = el('li'), name = el('span', `${p.name}, ${p.ramMb >= 1024 ? (p.ramMb / 1024).toFixed(1).replace('.', sv ? ',' : '.') + ' GB' : p.ramMb + ' MB'}`);
    const bar = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); bar.setAttribute('class', 'size'); bar.setAttribute('viewBox', '0 0 100 4'); bar.setAttribute('preserveAspectRatio', 'none'); bar.setAttribute('width', '100%'); bar.setAttribute('aria-hidden', 'true');
    const fill = document.createElementNS('http://www.w3.org/2000/svg', 'path'); fill.setAttribute('d', `M0 0H${Math.max(1, p.ramMb / top * 100)}V4H0z`); bar.append(fill);
    li.append(name, bar);
    if (!complete) { /* sizes only: what cannot be seen whole cannot be closed from here */ }
    else if (p.protected) li.append(el('small', t('Behövs', 'Needed')));
    else if (!canCloseProgram(p)) li.append(el('small',t('Identitet saknas','Identity unavailable')));
    else { const b = el('button', t('Stäng', 'Close'), 'secondary'); b.type = 'button'; b.setAttribute('aria-label', t('Stäng ', 'Close ') + p.name); b.addEventListener('click', () => ask(p)); li.append(b); }
    return li;
  });
  $('programs').replaceChildren(...rows.slice(0, 3)); $('programs-more').replaceChildren(...rows.slice(3)); $('others').hidden = rows.length <= 3;
}
function ask(p) {
  asked = { ...p, on: target }; $('ask-t').textContent = t(`Stänga ${p.name}?`, `Close ${p.name}?`);
  $('ask-p').textContent = t(`Programmet avslutas direkt på datorn. Det du inte har sparat i ${p.name} försvinner.`, `The program ends at once on the computer. Anything unsaved in ${p.name} is lost.`);
  $('ask').showModal();
}
async function closeProgram() {
  const p = asked; asked = null; $('ask').close(); if (!p || p.on !== target || !canCloseProgram(p)) return;
  $('freed').textContent = t(`Stänger ${p.name}…`, `Closing ${p.name}…`);
  let failed = null, allVerified=true;
  // The largest first. Closing the main process often ends the others, so one that is already gone is not a fault.
  for (const one of p.processes) {
    if (p.on !== target) return;
    try {
      const r=await call('POST','/api/aura/workbench/link/workspace/kill-process',{pid:one.pid,expectedName:one.name,expectedBirth:one.birthId,chat:'JACO Live'},30_000);
      if(r?.status!=='DONE'||r.verified!==true||r.result!=='terminated'||r.pid!==one.pid||r.birthId!==one.birthId){failed='PROCESS_STOP_UNVERIFIED';break;}
    }
    catch(e){if(e.message==='PROCESS_NOT_FOUND'){allVerified=false;}else{failed=e.message;break;}}
  }
  // Closed only when the computer no longer lists it.
  const left = failed ? null : await inventory().then(list => programs(list, Infinity).find(x => x.name.toLowerCase() === p.name.toLowerCase()) || false, () => null);
  $('freed').textContent = failed || left === null ? t(`Det gick inte att bekräfta att ${p.name} stängdes${failed ? ` (${failed})` : ''}.`, `It could not be confirmed that ${p.name} closed${failed ? ` (${failed})` : ''}.`)
    : left ? t(`${p.name} är inte helt stängt. ${left.processes.length} delar är kvar eller har startat igen.`, `${p.name} is not completely closed. ${left.processes.length} parts remain or have started again.`)
    : allVerified?t(`${p.name} är stängt. Processkvitton verifierade.`,`${p.name} closed. Process receipts verified.`):t(`${p.name} syns inte längre. Alla avslut kunde inte knytas till ditt anrop.`,`${p.name} is no longer listed. Not every exit could be attributed to your request.`);
  void slow();
}

// Every process, not only the largest: a program is closed whole or not offered.
const inventory = () => call('POST', '/api/aura/workbench/link/workspace/processes', { limit: 1000 }).then(r => { if (!Array.isArray(r.processes) || r.truncated) throw Error('PROCESSES_INCOMPLETE'); return r.processes; });
let slowBusy = false;
async function slow() {
  if (slowBusy || !target || document.hidden || stopped) return;
  slowBusy = true;
  const [plan, memory, health, all] = await Promise.allSettled([call('GET', '/api/aura/plan'), call('POST', '/api/aura/workbench/link/memory/read', { query: '', limit: 30, since: '', kind: '', goalId: '' }), call('GET', '/api/aura/workbench/health'), inventory()]);
  slowBusy = false;
  if (plan.status === 'fulfilled' && Array.isArray(plan.value.plans)) { plans = plan.value.plans; showGoals(); }
  if (memory.status === 'fulfilled') { notes = memory.value.entries || []; }
  showTalk();
  if (health.status === 'fulfilled') { const h = health.value.health || health.value; showPrograms(h, all.status === 'fulfilled' ? all.value : (h.topProcesses || []).map(p => ({ ...p, protected: true })), all.status === 'fulfilled'); }
}

$('watch').addEventListener('click', () => { watching = true; $('watch').disabled = true; $('watch').textContent = t('Hämtar bilden…', 'Getting the picture…'); void live(); });
$('stop').addEventListener('click', () => stopWatching());
$('write').addEventListener('submit', send);
$('words').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && matchMedia('(hover: hover)').matches) { event.preventDefault(); $('write').requestSubmit(); } });
$('ask-yes').addEventListener('click', () => void closeProgram());
$('ask-no').addEventListener('click', () => $('ask').close());
$('host').addEventListener('change', () => { choose($('host').value); void readHosts(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { void live(); void slow(); } });
setInterval(() => { if (!stopped) void live(); }, LIVE_MS);
setInterval(() => void slow(), SLOW_MS);
setInterval(() => { if (!document.hidden) void readHosts(); }, 30_000);
async function begin() {
  const status = await fetch('/link/v1/hosts', { cache: 'no-store' }).then(r => r.status).catch(() => 500);
  if (status === 200) return connect();
  gate(status);
  if (status >= 500) setTimeout(begin, 10_000);
}
void begin();
