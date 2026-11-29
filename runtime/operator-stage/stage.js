// Aura Operator Stage: Aura in the middle and the conversation as the focus. Beside her, glass holograms of
// what she works with: the strategy board, her browser and the tools she calls. A panel lights up blue while she
// uses it or talks about it, then fades; she looks at it, then back at the operator. Everything shown comes from
// real runtime receipts (MCP call log, live mission stream, gameboard, browser frames) and the IDE's chat session.
import { GOOGLE_REMOTE_URL, stageIdeIntent, workspaceReplyText } from '/vendor/workspace-actions.mjs';
import { createPerformancePlan, createCueGate } from '/vendor/auraPerformance.mjs';
import { analyzeAuraSpeech } from '/vendor/auraSpeechAnalysis.mjs';
import { pcmSamples } from '/vendor/speech-parts.mjs';
import { richSegments, readableEvent, colourTokens, repeatLabel } from '/vendor/stageText.mjs';
import { init as initSetup } from '/setup.js';

const $ = id => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const viewQuery = new URLSearchParams(location.search);
const detachedTerminal = viewQuery.get('inspect') === 'terminal' ? (viewQuery.get('name') || '').slice(0, 120) : null;
const detachedCdp = viewQuery.get('inspect') === 'cdp';
const detachedLive = viewQuery.get('inspect') === 'live';
const detached = detachedLive || detachedCdp || detachedTerminal !== null;
const workWindows = new Map();
let remoteBudget = false;

// ---------- Aura: her 3D lightform (the IDE portrait's rig) ----------
// She looks at the panel she works in, then back at the operator (eye contact); she does not follow the mouse.
const aura = (() => {
  let rig = null, fallback = null, idle = 0, held = false, gazeTimer = 0, speechGaze = false, compact = false, economy = false;
  const state = { active: false, speaking: false, listening: false, x: 0, y: 0 };
  const apply = () => rig?.setState({ active: state.active, conversation: state.conversation });
  if (!detached) import('/vendor/aura-rig.mjs')
    .then(({ createAuraRigLightform }) => createAuraRigLightform($('orb'), { trackPointer: false, stars: false, fullFigure: true, operatorStudio: true, onError: () => { fallback ??= particleOrb(); fallback.setSuspended(compact); fallback.setEconomy(economy); } }))
    // The whole figure gets the room; the legacy lightform keeps the centred portrait layout.
    .then(instance => { if ($('orb').dataset.avatarVersion === 'V31') document.body.classList.add('full-body'); return instance; })
    .then(instance => { rig = instance; rig.setSuspended(compact); rig.setEconomy(economy); rig.setState(state); })
    .catch(error => { console.warn('Aura rig unavailable, using particle fallback:', error?.message || error); fallback ??= particleOrb(); fallback.setSuspended(compact); fallback.setEconomy(economy); });
  return {
    setEconomy(on) { economy = on; rig?.setEconomy(on); fallback?.setEconomy(on); },
    setCompact(on) {
      if (on && !compact && rig && $('orb').dataset.studio === 'operator') {
        const canvas = $('orb'), bounds = canvas.getBoundingClientRect();
        const avatar = $('aura').getBoundingClientRect();
        const headTop = Number(canvas.dataset.headTop) || .045;
        const size = Math.min(canvas.width, canvas.height * (Number(canvas.dataset.headSize) || .27));
        if (bounds.width && size > 0) {
          const center = (avatar.left + avatar.width / 2 - bounds.left) * canvas.width / bounds.width;
          const portrait = document.createElement('canvas');
          portrait.width = portrait.height = 128;
          try {
            portrait.getContext('2d').drawImage(canvas, center - size / 2, canvas.height * headTop, size, size, 0, 0, 128, 128);
            $('auraStill').src = portrait.toDataURL('image/png');
          } catch { /* The bundled still remains available. */ }
        }
      }
      compact = on;
      rig?.setSuspended(on);
      fallback?.setSuspended(on);
    },
    pulse(amount = 0.6) {
      fallback?.pulse(amount);
      state.active = true; apply();
      clearTimeout(idle); idle = setTimeout(() => { state.active = held; apply(); }, 4000);
    },
    hold(on) { held = on; state.conversation = on; if (on) state.active = true; else { clearTimeout(idle); idle = setTimeout(() => { state.active = false; apply(); }, 1500); } apply(); fallback?.pulse(on ? 0.5 : 0); },
    voice(stream,playing=Boolean(stream)) { state.speaking=playing; rig?.setState({audioSource:stream||null,speaking:playing,...(!playing?{speechPlayback:null}:{})});fallback?.pulse(playing?.4:0); },
    speechPlayback(audio,timeline){rig?.setState({speechPlayback:timeline?{audio,timeline}:null});},
    motion(action){return rig?.requestMotion(action)===true;},
    async motionStyle(feedback){return (await rig?.motionStyleFeedback(feedback))===true;},
    expression(value){rig?.setState({presentationTone:value});},
    clearPresentation(){speechGaze=false;clearTimeout(gazeTimer);rig?.setState({x:0,y:0,presentationTone:'neutral'});},
    present(el){if(!el)return false;const a=$('orb').getBoundingClientRect(),b=el.getBoundingClientRect();return rig?.requestMotion(b.left+b.width/2<a.left+a.width/2?'present-left':'present-right')===true;},
    listening(on) { state.listening = on; rig?.setState({ listening: on }); },
    // Turn toward an element on screen, hold, then look straight ahead again.
    lookAt(el, ms = 2400, priority=false) {
      if(speechGaze&&!priority)return;
      if(priority)speechGaze=true;
      const c = $('orb').getBoundingClientRect(), r = el.getBoundingClientRect();
      const x = Math.max(-1, Math.min(1, ((r.left + r.width / 2) - (c.left + c.width / 2)) / (innerWidth / 2)));
      // Seen whole, her eyes are near the top of the canvas, not in its middle.
      const eyes = document.body.classList.contains('full-body') ? 0.12 : 0.5;
      const y = Math.max(-1, Math.min(1, ((r.top + r.height / 2) - (c.top + c.height * eyes)) / (innerHeight / 2)));
      rig?.setState({ x, y });
      clearTimeout(gazeTimer); gazeTimer = setTimeout(() => {speechGaze=false;rig?.setState({x:0,y:0});}, ms);
    },
  };
})();

function particleOrb() {
  document.body.classList.remove('full-body');
  // A fresh canvas: one that already handed out a WebGL context cannot give a 2D one.
  const used = $('orb'), canvas = used.cloneNode(); used.replaceWith(canvas);
  const ctx = canvas.getContext('2d');
  const N = 700, pts = Array.from({ length: N }, (_, i) => {
    const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(1 - y * y), phi = i * Math.PI * (3 - Math.sqrt(5));
    return { x: Math.cos(phi) * r, y, z: Math.sin(phi) * r };
  });
  let energy = 0.15, target = 0.15, t = 0, raf = 0, last = 0, economy = false;
  function frame(now = performance.now()) {
    raf = requestAnimationFrame(frame);
    if (document.hidden || (economy && now - last < 1000 / 15 - 1)) return;
    last = now;
    t += reduceMotion ? 0 : 0.006 + energy * 0.02;
    energy += (target - energy) * 0.05; target = Math.max(0.15, target * 0.985);
    const w = canvas.width, h = canvas.height, cx = w / 2, cy = h / 2, R = w * 0.3 * (1 + energy * 0.12);
    ctx.clearRect(0, 0, w, h);
    const ca = Math.cos(t), sa = Math.sin(t), cb = Math.cos(t * 0.6), sb = Math.sin(t * 0.6);
    for (const p of pts) {
      const x = p.x * ca - p.z * sa; let z = p.x * sa + p.z * ca; const y = p.y * cb - z * sb; z = p.y * sb + z * cb;
      const s = (z + 2) / 3;
      ctx.fillStyle = `rgba(${170 + 85 * energy | 0},220,255,${0.25 + s * 0.6})`;
      ctx.fillRect(cx + x * R, cy + y * R, 1.2 + s * 1.6, 1.2 + s * 1.6);
    }
  }
  frame();
  return {
    pulse: (amount = 0.6) => { target = Math.min(1, target + amount); },
    setEconomy(on) { economy = on; },
    setSuspended(on) {
      if (on) { cancelAnimationFrame(raf); raf = 0; }
      else if (!raf) frame();
    },
  };
}

// ---------- Holograms beside Aura ----------
const PANELS = {
  mission: { title: 'Strategy', rail: 'railLeft', board: true },
  browser: { title: 'Browser', rail: 'railRight', view: true },
  tools: { title: 'Live activity', rail: 'railRight' },
};
const holos = new Map();
function syncWorkBudget() {
  if (detached) return;
  for (const [key, popup] of workWindows) if (popup.closed) workWindows.delete(key);
  const inspecting = [...holos.values()].some(({el,id}) =>
    (el.classList.contains('focus') || el.classList.contains('live')) &&
    (id === 'browser' || id === 'tools' || id.startsWith('term:')));
  const economy = remoteBudget || $('workMenu').open || !$('viewer').hidden || inspecting || workWindows.size > 0;
  document.body.classList.toggle('economy', economy);
  aura.setEconomy(economy);
}
function openWorkWindow(kind, name = '') {
  const params = new URLSearchParams({ inspect: kind });
  if (name) params.set('name', name);
  const key = params.toString();
  const existing = workWindows.get(key);
  if (existing && !existing.closed) { existing.focus(); return; }
  const popup = window.open('/?' + key, '_blank', 'popup,width=880,height=620');
  if (!popup) { note('Your browser blocked the work window.'); return; }
  popup.opener = null;
  workWindows.set(key, popup);
  syncWorkBudget();
}
function holo(id) {
  if (holos.has(id)) return holos.get(id);
  const spec = PANELS[id];
  if (!spec) throw new Error('UNKNOWN_PANEL ' + id);
  const el = document.createElement('section');
  const isTerminal = id.startsWith('term:');
  el.className = 'holo' + (spec.board ? ' board' : '') + (spec.view ? ' browser' : '') + (isTerminal || id === 'tools' ? ' terminal-glass' : ''); el.dataset.panel = id; el.tabIndex = 0;
  el.setAttribute('aria-label', spec.title);
  el.innerHTML = `<div class="holo-head"><span class="light"></span><span class="grow"></span>${spec.view ? '<button type="button" data-a="enlarge">Enlarge</button><button type="button" data-a="cdp">CDP window</button>' : isTerminal || id === 'tools' ? '<button type="button" data-a="terminal">Open window</button>' : ''}</div>`
    + (spec.view ? '<div class="holo-view"><img alt="What Aura sees in her browser"><span class="cap">No frame yet</span></div>' : '')
    + `<div class="holo-body">${spec.board ? '<div class="board-host"></div>' : ''}<ol></ol><div class="none">Nothing yet</div></div>`;
  el.querySelector('.grow').textContent = spec.title;
  $(spec.rail).appendChild(el);
  const h = { id, el, list: el.querySelector('ol'), none: el.querySelector('.none'), liveTimer: 0 };
  el.addEventListener('click', e => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'enlarge') return openViewer();
    if (a === 'cdp') return openWorkWindow('cdp');
    if (a === 'terminal') return id === 'tools' ? openWorkWindow('live') : openWorkWindow('terminal', id.slice(5));
    el.classList.contains('focus') ? unfocus(id) : focus([id], { by: 'operator' });
  });
  el.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); el.click(); } });
  holos.set(id, h);
  return h;
}
// A panel Aura uses lights up blue (the glow then fades out over a few seconds), she glances at it,
// and a beam shows the action.
function activate(id, { look = true } = {}) {
  const h = holo(id);
  h.el.classList.add('live');
  clearTimeout(h.liveTimer);
  h.liveTimer = setTimeout(() => {
    h.el.classList.remove('live');
    syncWorkBudget();
  }, h.el.classList.contains('terminal-glass') ? 12000 : 2200);
  syncWorkBudget();
  if (look) aura.lookAt(h.el);
}
// Terminal colouring (operator 2026-11-28: "more glow and colours on the code"). The real line is split into
// tokens and each token is a text node in a span, so nothing from a mission or tool is ever parsed as HTML.
function colourLine(li, text) {
  for (const token of colourTokens(text)) {
    if (token.kind === 'text') { li.append(token.text); continue; }
    const span = document.createElement('span'); span.className = 't-' + token.kind; span.textContent = token.text;
    li.append(span);
  }
}
// One activity line: readable, stamped with the time it happened, and a line that repeats is counted on one row.
function activityRow(list, text, tone, at) {
  const line = readableEvent(text), key = tone + '|' + line;
  const when = new Date(at ?? Date.now());
  const time = (Number.isNaN(when.getTime()) ? new Date() : when).toLocaleTimeString('sv-SE');
  const last = list.lastElementChild;
  if (last?.dataset.key === key) {
    last.dataset.count = String(Number(last.dataset.count) + 1);
    last.querySelector('.t-time').textContent = time;
    last.querySelector('.t-repeat').textContent = repeatLabel(Number(last.dataset.count));
    return last;
  }
  const li = document.createElement('li'); li.dataset.key = key; li.dataset.count = '1'; li.title = String(text);
  const stamp = document.createElement('span'); stamp.className = 't-time'; stamp.textContent = time;
  const repeat = document.createElement('span'); repeat.className = 't-repeat';
  li.append(stamp); colourLine(li, line); li.append(repeat);
  li.className = tone; list.appendChild(li);
  return li;
}
function addLine(id, text, tone = '', { max = 9, quiet = false, at } = {}) {
  const h = holo(id);
  if (id === 'tools') {
    const row = activityRow(h.list, text, tone, at);
    if (!quiet) row.classList.add('new');
  } else {
    const li = document.createElement('li'); colourLine(li, String(text)); li.title = text;
    li.className = [tone, quiet ? '' : 'new'].filter(Boolean).join(' ');
    h.list.appendChild(li);
  }
  while (h.list.children.length > max) h.list.firstElementChild.remove();
  h.none.hidden = true;
  if (!quiet) activate(id);
}
// What Aura is talking about: enlarged with a glow, turned toward her, until the conversation moves on.
let focusTimer = 0;
function focus(ids, { by = 'aura', speech = false } = {}) {
  const wanted = new Set(ids.filter(id => PANELS[id]).slice(0, 2));
  if (!wanted.size) return;
  for (const h of holos.values()) h.el.classList.toggle('focus', wanted.has(h.id));
  for (const id of wanted) holo(id).el.classList.add('focus');
  aura.lookAt(holo([...wanted][0]).el, 3000, speech||by==='operator');
  if (wanted.has('browser')) refreshBrowserView();
  if (wanted.has('mission')) { boardKey = ''; refreshBoard(); } // replay the strategy line when it is shown
  clearTimeout(focusTimer);
  if (by === 'aura') focusTimer = setTimeout(() => unfocus(), 45000);
  syncWorkBudget();
}
function unfocus(id) { for (const h of holos.values()) if (!id || h.id === id) h.el.classList.remove('focus'); syncWorkBudget(); }
const MENTIONS = {
  mission: /(pågår|pågående|uppdrag|mission|planen|strategi|nästa steg|arbetar med|jobbar med|current work|in progress)/i,
  browser: /(webbläsar|browser|wikipedia|google|webbsida|webbplats|fliken|the page)/i,
  tools: /(verktyg|terminal|kommando|tool call|verktygsanrop)/i,
};
function mentioned(text) { return Object.entries(MENTIONS).filter(([, re]) => re.test(text)).map(([id]) => id); }

// ---------- Strategy board: only the steps, and a blue line into the step being worked on ----------
let boardKey = '', lastPlan = null, missionActions = [];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function renderBoard(plan, subs) {
  const h = holo('mission'), host = h.el.querySelector('.board-host');
  if (!plan?.nodes?.length) { host.innerHTML = ''; return; }
  const key = JSON.stringify([plan.identity, plan.nodes.map(n => n.status), subs]);
  if (key === boardKey) return; boardKey = key;
  const nodes = plan.nodes.slice(0, 8), rowH = 34, top = 34;
  const running = nodes.findIndex(n => n.status === 'RUNNING');
  const subH = running >= 0 ? subs.length * 20 + 8 : 0;
  const y = i => top + i * rowH + (running >= 0 && i > running ? subH : 0);
  let svg = `<text class="goal" x="0" y="14">${esc(String(plan.objective || '').slice(0, 52))}</text>`;
  // The strategy as a line: a glowing point leads it from the first step to where Aura is now, each step lights up
  // as the line reaches it, and at the step being worked on the line opens into its sub-steps.
  const done = n => ['VERIFIED', 'DONE'].includes(n.status);
  const reach = running >= 0 ? running : Math.max(0, nodes.map(done).lastIndexOf(true));
  const STEP = 0.4, traceDur = Math.max(0.4, reach * STEP);
  svg += `<line class="spine" x1="10" y1="${y(0)}" x2="10" y2="${y(nodes.length - 1)}"/>`;
  if (reach > 0) {
    const trace = `M10,${y(0)}` + nodes.slice(1, reach + 1).map((_, k) => ` L10,${y(k + 1)}`).join('');
    svg += `<path class="trace" d="${trace}" pathLength="1" style="animation-duration:${traceDur}s"/>`
      + `<circle class="lead" r="3.6" style="animation-delay:${traceDur}s"><animateMotion dur="${traceDur}s" fill="freeze" path="${trace}"/></circle>`;
  }
  nodes.forEach((n, i) => {
    svg += `<g class="step ${esc(n.status)}" style="animation-delay:${Math.min(i, reach) * STEP}s"><circle class="node" cx="10" cy="${y(i)}" r="6"/><text x="26" y="${y(i) + 4}">${esc(String(n.title || n.identity).slice(0, 38))}</text></g>`;
  });
  if (running >= 0 && subs.length) {
    const y0 = y(running), lastY = y0 + 8 + subs.length * 20;
    const branch = `M10,${y0} C30,${y0} 34,${y0 + 10} 34,${y0 + 18} L34,${lastY - 10}`;
    svg += `<path class="branch" d="${branch}" style="animation-delay:${traceDur}s"/>`
      + `<circle class="lead" r="3.2" visibility="hidden" style="animation-delay:${traceDur + 1.1}s"><set attributeName="visibility" to="visible" begin="${traceDur}s"/><animateMotion begin="${traceDur}s" dur="1.1s" fill="freeze" path="${branch}"/></circle>`;
    subs.forEach((s, j) => {
      const sy = y0 + 18 + j * 20;
      svg += `<g class="sub"><circle cx="34" cy="${sy}" r="2.6"/><text x="44" y="${sy + 4}" style="animation-delay:${traceDur + 0.5 + j * 0.15}s">${esc(s)}</text></g>`;
    });
  }
  const height = y(nodes.length - 1) + 16;
  host.innerHTML = `<svg viewBox="0 0 340 ${height}" height="${height}" role="img" aria-label="Strategy steps">${svg}</svg>`;
  h.none.hidden = true;
}
let boardBusy = false;
async function refreshBoard() {
  // A hidden page is not looked at, and a slow answer must not stack up behind itself.
  if (boardBusy || document.hidden) return;
  boardBusy = true;
  try {
    const g = await (await fetch('/api/aura/workbench/gameboard', { cache: 'no-store' })).json();
    const plan = (g.plans || []).find(p => p.status === 'ACTIVE') || (g.plans || [])[0];
    // Sub-steps: the actions Nova actually ran for the current mission of this plan (observed, newest last).
    const mission = (g.missions || []).find(m => m.graphId === plan?.identity && /RUNNING|ACTIVE|PLANNING/.test(m.status)) || (g.missions || []).find(m => m.graphId === plan?.identity);
    const subs = (g.activity || []).filter(a => a.missionId === mission?.identity && a.taskType).slice(0, 5).reverse().map(a => `${a.taskType} ${a.outcome === 'VERIFIED' ? 'verified' : String(a.outcome || '').toLowerCase()}`);
    const changed = lastPlan && JSON.stringify(lastPlan.nodes?.map(n => n.status)) !== JSON.stringify(plan?.nodes?.map(n => n.status));
    lastPlan = plan; missionActions = subs;
    renderBoard(plan, subs);
    if (changed) activate('mission');
  } catch { /* runtime restarting */ } finally { boardBusy = false; }
}
if (!detached) setInterval(refreshBoard, 4000);
document.addEventListener('visibilitychange', () => { if (!detached && !document.hidden) void refreshBoard(); });

// ---------- Conversation: the same encrypted chat session the IDE uses ----------
const log = $('log');
const history = [];
function atBottom() { return log.scrollHeight - log.scrollTop - log.clientHeight < 80; }
function message(role, content, meta = '') {
  // Older history can contain an echoed runtime envelope instead of an assistant reply.
  if (role === 'assistant' && /^(?:\*\*)?WORKSPACE_AND_TOOL_CONTEXT\b/.test(content.trimStart())
      && /^TOOL_TRANSCRIPT\b/m.test(content)) {
    content = 'Aura had no reply to display for this turn.';
  }
  const stick = atBottom();
  const el = document.createElement('div'); el.className = 'msg ' + role;
  if (role === 'assistant') for (const part of richSegments(content)) {
    if (part.kind === 'text') { el.append(part.text); continue; }
    const node = document.createElement(part.kind === 'block' ? 'pre' : part.kind); node.textContent = part.text; el.append(node);
  } else el.textContent = role === 'system' ? readableEvent(content, 400) : content;
  if (meta) { const m = document.createElement('span'); m.className = 'meta'; m.textContent = meta; el.appendChild(m); }
  log.appendChild(el); while (log.children.length > 40) log.firstElementChild.remove();
  if (stick || role === 'user') log.scrollTop = log.scrollHeight;
  return el;
}
async function api(path, body, ms = 15000) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) throw new Error(data.hint?.message || data.error || `HTTP ${res.status}`);
  return data;
}
async function loadHistory() {
  try {
    const data = await (await fetch('/api/aura/chat/session', { cache: 'no-store' })).json();
    for (const m of (data.messages || []).filter(m => m.role !== 'system').slice(-8)) {
      history.push({ role: m.role, content: m.content });
      message(m.role, m.role === 'assistant' ? workspaceReplyText(m.content) : m.content);
    }
    log.scrollTop = log.scrollHeight;
  } catch { message('system', 'Chat history could not be read. You can still talk to Aura.'); }
}

// ---------- Voice: Aura answers aloud in her voice; the operator can talk to her ----------
function note(text) { const n = $('voiceNote'); n.textContent = text; n.hidden = !text; }
const stored = key => { try { return localStorage.getItem(key) === '1'; } catch { return false; } };
const store = (key, on) => { try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* storage unavailable */ } };
const voice = (() => {
  let readAloud = stored('jaco.stage.voice'), current = null;
  const show = () => $('voice').setAttribute('aria-pressed', String(readAloud));
  show();
  function stop() { const c = current; current = null; try { c?.cancel(); } catch { /* already stopped */ } aura.voice(null);aura.clearPresentation(); }
  // The sound output is opened by a press or a key (browsers refuse it otherwise) and then kept.
  let sound = null;
  const wake = () => { try { sound ??= new AudioContext({ sampleRate: 24000 }); if (sound.state === 'suspended') void sound.resume(); } catch { sound = null; } };
  addEventListener('pointerdown', wake, true); addEventListener('keydown', wake, true);
  // Plays each part while it is still being generated. Returns how many parts were heard, so the caller can speak
  // the rest from whole files if streaming is not available.
  async function speakStreamed(parts, lang, handle, controller) {
    wake();
    if (!sound) return 0;
    await Promise.race([sound.resume().catch(() => {}), new Promise(r => setTimeout(r, 300))]);
    if (sound.state !== 'running') return 0;
    const out = sound.createGain(), tap = sound.createMediaStreamDestination(), sources = new Set();
    out.connect(sound.destination); out.connect(tap);
    const disconnect=()=>{sources.forEach(s=>{try{s.stop();}catch{}});try{out.disconnect();tap.disconnect();}catch{}};
    handle.onCancel.push(disconnect);
    const request = part => fetch('/api/aura/voice/stream', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ text: part, lang }) });
    let at = 0, next = request(parts[0]), heard = 0, started = false;
    for (let i = 0; i < parts.length; i++) {
      let pieces = 0;
      try {
        const response = await next;
        if (!response.ok || !response.body) break;
        const reader = response.body.getReader();
        let carry = null;
        for (;;) {
          const { done, value } = await reader.read();
          if (current !== handle) return parts.length;
          if (done) break;
          // The next part is asked for as soon as this one starts, so there is no pause between them.
          if (!pieces++ && i + 1 < parts.length) { next = request(parts[i + 1]); next.catch(() => {}); }
          const read = pcmSamples(carry, value); carry = read.carry;
          if (!read.samples.length) continue;
          const buffer = sound.createBuffer(1, read.samples.length, 24000); buffer.copyToChannel(read.samples, 0);
          const source = sound.createBufferSource(); source.buffer = buffer; source.connect(out);
          at = Math.max(at, sound.currentTime + 0.05); source.start(at); at += buffer.duration;
          sources.add(source); source.onended = () => sources.delete(source);
          if (!started) { started = true; aura.voice(tap.stream); }
        }
      } catch (error) { if (controller.signal.aborted) return parts.length; if (!pieces) break; }
      if (!pieces) break;
      heard = i + 1;
    }
    // Wait until the last scheduled sound has played.
    while (current === handle && sound.currentTime < at) await new Promise(r => setTimeout(r, 100));
    disconnect();aura.voice(null);return heard;
  }
  // Sentence by sentence: the next one is synthesized while the current one plays, so she starts quickly.
  async function speak(plan,onCue=()=>{}) {
    stop();
    const {text,parts}=plan;if(!parts.length)return;
    const lang = /[åäö]|\b(och|jag|det|är|inte|du|har)\b/i.test(text) ? 'sv-SE' : 'en-US';
    const controller = new AbortController(), audio = new Audio(), urls = [];
    let generation=0,index=0;
    const gate=createCueGate(onCue),token=gate.begin();
    const clear=()=>{generation++;aura.speechPlayback(null,null);};
    const cue=()=>gate.play(token,index,parts[index]?.cues);
    const handle = { onCancel:[], cancel() { gate.cancel();controller.abort(); audio.pause(); clear();this.onCancel.forEach(f=>f());urls.forEach(u => URL.revokeObjectURL(u)); } };
    current = handle;
    const synth = part => fetch('/api/aura/voice/speak', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ text: part, lang }) })
      .then(async r=>{if(!r.ok)throw Error('VOICE_UNAVAILABLE');const blob=await r.blob();if(controller.signal.aborted)throw Error('VOICE_CANCELLED');const url=URL.createObjectURL(blob);urls.push(url);return {url,analysis:analyzeAuraSpeech(blob,controller.signal)};});
    audio.onplay=()=>{if(current!==handle)return;let stream=null;try{stream=audio.captureStream?.()??null;}catch{}aura.voice(stream,true);cue();};
    const play=part=>new Promise((resolve,reject)=>{
      clear();const g=generation;
      void part.analysis.then(timeline=>{if(timeline&&current===handle&&g===generation&&!controller.signal.aborted)aura.speechPlayback(audio,timeline);});
      const finish=error=>{controller.signal.removeEventListener('abort',cancel);clear();error?reject(error):resolve();};
      const cancel=()=>finish(Error('VOICE_CANCELLED'));
      controller.signal.addEventListener('abort',cancel,{once:true});
      audio.onended=()=>{aura.voice(null);finish();};
      audio.onerror=()=>finish(Error('VOICE_PLAYBACK_FAILED'));
      audio.src=part.url;audio.play().catch(finish);
    });
    try {
      // Keep streamed voice on the legacy view; V31 and explicit cues use measured PCM and actual audio-clock timing.
      const from = $('orb').dataset.avatarVersion!=='V31'&&!parts.some(p=>p.cues?.length)?await speakStreamed(parts.map(p=>p.text),lang,handle,controller):0;
      if(current!==handle||from>=parts.length)return;
      let next = synth(parts[from].text);
      for (let i = from; i < parts.length; i++) {
        const part = await next; if (current !== handle) return;
        index=i;aura.expression('neutral');
        if (i + 1 < parts.length) { next = synth(parts[i + 1].text); next.catch(() => {}); }
        await play(part); if (current !== handle) return;
      }
    } catch (error) { if (!controller.signal.aborted) note(`Aura's voice was unavailable (${error?.message || error}).`); }
    finally { if (current === handle) {gate.cancel();current=null;clear();handle.onCancel.forEach(f=>f());aura.voice(null);aura.clearPresentation();urls.forEach(u => URL.revokeObjectURL(u));} }
  }
  $('voice').addEventListener('click', () => { readAloud = !readAloud; store('jaco.stage.voice', readAloud); show(); if (!readAloud) stop(); });
  return { speak, stop, get on() { return readAloud; }, set on(v) { readAloud = v; store('jaco.stage.voice', v); show(); }, get speaking() { return Boolean(current); } };
})();

// Conversation: listen, send after a short pause, hear her answer, listen again. Browser speech recognition;
// in Chrome it is Google's service, so the words leave this computer (the same note the IDE portrait gives).
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let talking = false, recognition = null, quickEnds = 0, busy = false;
if (!Recognition) { $('talk').disabled = true; $('talk').title = 'This browser has no speech recognition'; }
function stopListening() {
  const r = recognition; recognition = null;
  try { r?.abort(); } catch { /* already stopped */ }
  $('talk').classList.remove('listening'); aura.listening(false);
}
function listen() {
  if (!talking || !Recognition || recognition || busy || voice.speaking || document.hidden) return;
  const r = new Recognition(); recognition = r;
  r.lang = 'sv-SE'; r.continuous = true; r.interimResults = true;
  let silence = 0; const startedAt = Date.now();
  r.onresult = e => {
    if (recognition !== r) return;
    voice.stop(); // talking over her interrupts her, like in a real conversation
    let finals = '', interim = '';
    for (const result of e.results) (result.isFinal ? (finals += result[0].transcript) : (interim += result[0].transcript));
    const spoken = [finals.trim(), interim.trim()].filter(Boolean).join(' ');
    $('input').value = spoken;
    clearTimeout(silence);
    if (spoken) silence = setTimeout(() => {
      if (recognition !== r) return;
      const text = $('input').value.trim(); stopListening();
      if (text) { $('input').value = ''; send(text); }
    }, 1300);
  };
  r.onerror = e => {
    if (recognition !== r || e.error === 'no-speech' || e.error === 'aborted') return;
    note(e.error === 'not-allowed' ? 'The microphone is blocked for this page. Allow it in the address bar and press Talk again.' : `Listening failed (${e.error}).`);
    setTalking(false);
  };
  r.onend = () => {
    if (recognition !== r) return;
    recognition = null; $('talk').classList.remove('listening'); aura.listening(false);
    quickEnds = Date.now() - startedAt < 800 ? quickEnds + 1 : 0;
    if (quickEnds >= 3) { note('Listening stopped: the microphone did not stay open.'); setTalking(false); return; }
    setTimeout(listen, 300);
  };
  try { r.start(); $('talk').classList.add('listening'); aura.listening(true); }
  catch { recognition = null; }
}
// The browser's own microphone question, raised as soon as the page opens, so talking works on the first press.
async function askMicrophone() {
  if (!Recognition || !navigator.mediaDevices?.getUserMedia) return false;
  try { if ((await navigator.permissions?.query({ name: 'microphone' }))?.state === 'granted') return true; } catch { /* no permissions API */ }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach(t => t.stop());
    note('Microphone allowed. Press Talk to speak with Aura.');
    return true;
  } catch (error) {
    note(error?.name === 'NotAllowedError'
      ? 'The microphone is blocked for this page. Click the lock in the address bar, allow the microphone, and press Talk.'
      : `The microphone could not be opened (${error?.name || error}).`);
    return false;
  }
}
if (!detached) setTimeout(askMicrophone, 1200);
async function setTalking(on) {
  talking = on; $('talk').setAttribute('aria-pressed', String(on));
  if (!on) { stopListening(); return; }
  if (!await askMicrophone()) { talking = false; $('talk').setAttribute('aria-pressed', 'false'); return; }
  note('Listening. Speech recognition in Chrome uses Google\'s service.'); voice.on = true; quickEnds = 0; listen();
}
$('talk').addEventListener('click', () => setTalking(!talking));
document.addEventListener('visibilitychange', () => { if (!detached) { if (document.hidden) { stopListening(); voice.stop(); } else listen(); } });

async function send(text) {
  const ideIntent = stageIdeIntent(text);
  if (ideIntent) setIde(true);
  if (ideIntent === 'open') { listen(); return; }
  busy = true; $('send').disabled = true; aura.hold(true); unfocus(); stopListening(); voice.stop();
  const id = crypto.randomUUID(), started = performance.now();
  message('user', text);
  // Asking what is going on brings the strategy forward while Aura answers.
  if (MENTIONS.mission.test(text) || /vad (händer|gör du)|what are you doing|what's happening/i.test(text)) focus(['mission']);
  const thinking = message('assistant', 'Aura is thinking…'); thinking.classList.add('thinking');
  $('auraLine').textContent = 'Thinking…';
  let answer='',plan=null;
  const perform=cue=>{
    if(cue.type==='focus'){focus([cue.value],{speech:true});if(!plan?.parts.some(p=>p.cues.some(c=>c.type==='motion')))aura.present(holos.get(cue.value)?.el);}
    else if(cue.type==='motion')aura.motion(cue.value);
    else if(cue.type==='expression')aura.expression(cue.value);
  };
  try {
    await api('/api/aura/chat/session/messages', { id, role: 'user', content: text });
    const data = await api('/api/aura/chat', {
      message: text, interactionMode: 'action', connectedSession: { id, source: 'Aura Operator Stage' },
      messagesHistory: [...history.slice(-12), { role: 'user', content: text }], ragContext: [],
    }, 370000);
    history.push({ role: 'user', content: text });
    const raw = String(data.reply || data.text || '').trim();
    if (!raw) throw new Error('The model returned an empty response.');
    plan=createPerformancePlan(raw,{enabled:!data.degraded&&!data.replayed});
    if (plan.parts.some(part => part.cues.some(cue => cue.type === 'open' && cue.value === 'code'))) setIde(true);
    answer=plan.text;
    const meta = [data.degraded ? 'status reply, no model answered' : null, data.modelUsed || [data.provider, data.model].filter(Boolean).join('/'), `${((performance.now() - started) / 1000).toFixed(1)} s`].filter(Boolean).join(' · ');
    thinking.remove(); message('assistant', answer, meta);
    if(!data.degraded&&!data.replayed&&!plan.parts.some(p=>p.cues.some(c=>c.type==='focus'))){
      const panels=mentioned(answer);if(panels.length&&plan.parts[0])plan.parts[0].cues.unshift({type:'focus',value:panels[0]});
    }
    history.push({ role: 'assistant', content: answer });
    api('/api/aura/chat/session/messages', { id: `${id}:reply`, role: 'assistant', content: answer, meta }).catch(() => message('system', 'The reply is shown but could not be saved.'));
  } catch (error) {
    thinking.remove();
    message('system', error?.name === 'TimeoutError' ? 'No answer from the runtime in six minutes.' : `Aura could not answer: ${error?.message || error}`);
    if (!$('input').value) $('input').value = text;
  } finally { busy = false; $('send').disabled = false; aura.hold(false); $('auraLine').textContent = 'Here with you'; }
  // She answers aloud, then listens again when the operator is talking with her.
  if(answer&&plan){if(voice.on)await voice.speak(plan,perform);else for(const cue of (plan.parts.find(p=>p.cues.some(c=>c.type==='motion'))||plan.parts[0])?.cues||[])perform(cue);}
  listen();
}
for(const button of document.querySelectorAll('[data-motion-feedback]'))button.addEventListener('click',async()=>{
  const status=$('motionStyleStatus');button.disabled=true;
  try{status.textContent=await aura.motionStyle(button.dataset.motionFeedback)?'Style saved':'Style unavailable';}finally{button.disabled=false;}
});
$('composer').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('input').value.trim(); if (!text || busy) return;
  $('input').value = ''; $('input').style.height = ''; send(text);
});
$('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } });
$('input').addEventListener('input', e => { e.target.style.height = ''; e.target.style.height = Math.min(140, e.target.scrollHeight) + 'px'; });

// ---------- Source 1: MCP tool calls (what Aura actually ran) ----------
const seenCalls = new Set();
let firstPoll = true;
async function pollCalls() {
  if (document.hidden) return void setTimeout(pollCalls, 1000); // calls made meanwhile are read when it is shown
  try {
    const data = await (await fetch('/api/aura/workbench/mcp/calls')).json();
    for (const c of (data.calls || []).slice(-40)) {
      const id = `${c.at}|${c.server || c.id}|${c.tool}`; if (seenCalls.has(id)) continue; seenCalls.add(id);
      if (firstPoll) continue; // calls from before the stage opened stay out
      const server = String(c.server || c.id || 'mcp');
      const ok = c.outcome === 'ok', outcome = ok ? 'done' : c.outcome || 'failed';
      if (busy && ok && /^(?:repo[-_]write|repo[-_]edit|apply[-_]patch)$/.test(String(c.tool).toLowerCase())) setIde(true);
      addLine('tools', `> ${server}.${c.tool}  ${outcome}${c.ms != null ? '  ' + (c.ms / 1000).toFixed(1) + 's' : ''}`, ok ? 'ok' : c.outcome === 'refused' ? '' : 'fail', { max: 30 });
      if (server === 'browser') { activate('browser', { look: false }); refreshBrowserView(); }
      $('auraLine').textContent = `${ok ? 'Using' : 'Tried'} ${c.tool}`;
      aura.pulse(0.3);
    }
    firstPoll = false;
  } catch { /* the runtime may be restarting; keep polling */ }
  setTimeout(pollCalls, 1000);
}

// ---------- Aura's terminals: one window per name, with what ran there ----------
const shownTerminals = new Map();
function terminalRows(terminal) {
  return terminal.entries.slice(-3).flatMap(entry => [
    ['$ ' + entry.command, entry.ok ? 'ok' : 'fail'],
    ...String(entry.output ?? '').split('\n').filter(Boolean).slice(-6).map(line => [line, '']),
  ]);
}
function updateTerminalMenu(names) {
  const host = $('terminalWindows');
  const key = JSON.stringify(names);
  if (host.dataset.names === key) return;
  host.dataset.names = key;
  host.replaceChildren();
  if (!names.length) host.textContent = 'No terminals observed';
  for (const name of names) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.addEventListener('click', () => openWorkWindow('terminal', name));
    host.append(button);
  }
}
function showDetachedTerminal(terminal) {
  const host = $('inspectionBody');
  $('inspectionStatus').textContent = terminal ? '' : 'No transcript available for this terminal.';
  const key = terminal ? JSON.stringify(terminal.entries.slice(-3)) : '';
  if (host.dataset.transcript === key) return;
  host.dataset.transcript = key;
  const list = document.createElement('ol');
  list.className = 'terminal-transcript';
  for (const [text, tone] of terminal ? terminalRows(terminal) : []) {
    const row = document.createElement('li');
    row.className = tone;
    colourLine(row, text);
    list.append(row);
  }
  host.replaceChildren(list);
}
async function pollTerminals() {
  if (document.hidden) return void setTimeout(pollTerminals, 3000);
  try {
    const response = await fetch('/api/aura/terminals', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw Error('TERMINALS_UNAVAILABLE');
    const data = await response.json();
    if (!Array.isArray(data.terminals)) throw Error('TERMINALS_INVALID');
    if (detachedTerminal !== null) {
      showDetachedTerminal(data.terminals.find(terminal => terminal.name === detachedTerminal));
      return;
    }
    const names = new Set();
    updateTerminalMenu(data.terminals.map(terminal => terminal.name));
    for (const [index, t] of data.terminals.entries()) {
      const id = 'term:' + t.name; names.add(id);
      const stamp = t.entries.at(-1)?.at;
      if (!stamp || shownTerminals.get(id) === stamp) continue;
      PANELS[id] ??= { title: 'Terminal: ' + t.name, rail: index % 2 ? 'railLeft' : 'railRight' };
      const first = !shownTerminals.has(id); shownTerminals.set(id, stamp);
      const h = holo(id); h.list.replaceChildren();
      for (const [line, tone] of terminalRows(t)) addLine(id, line, tone, { max: 21, quiet: true });
      if (!first || Date.now() - Date.parse(stamp) < 20000) activate(id);
    }
    // A window the runtime no longer keeps is closed here too.
    for (const id of [...shownTerminals.keys()]) if (!names.has(id)) { shownTerminals.delete(id); holos.get(id)?.el.remove(); holos.delete(id); delete PANELS[id]; }
  } catch {
    if (detachedTerminal !== null) $('inspectionStatus').textContent = 'Terminal connection unavailable.';
  } finally {
    setTimeout(pollTerminals, detached || document.body.classList.contains('economy') ? 2500 : 1500);
  }
}

// ---------- The pages open in Aura's browser ----------
async function refreshTabs() {
  const h = holos.get('browser'); if ((!h && !detachedCdp) || document.hidden) return;
  try {
    const data = await (await fetch('/api/aura/browser/tabs', { cache: 'no-store', signal: AbortSignal.timeout(10000) })).json();
    let strip = detachedCdp ? $('inspectionTabs') : h.el.querySelector('.tabs');
    if (!strip) { strip = document.createElement('div'); strip.className = 'tabs'; h.el.querySelector('.holo-view').before(strip); }
    const tabs = data.tabs || [];
    strip.hidden = tabs.length < (detachedCdp ? 1 : 2);
    const tabsKey = JSON.stringify(tabs);
    if (strip.dataset.tabs === tabsKey) return;
    strip.dataset.tabs = tabsKey;
    strip.replaceChildren(...tabs.map(t => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = t.title || t.url; b.title = t.url;
      b.setAttribute('aria-pressed', String(t.current));
      b.addEventListener('click', async e => {
        e.stopPropagation();
        try {
          await api('/api/aura/browser/tabs/switch', { id: t.id });
          await refreshTabs(); refreshBrowserView();
        } catch {
          if (detachedCdp) $('inspectionStatus').textContent = 'Could not switch CDP tab.';
          else note('Could not switch CDP tab.');
        }
      });
      return b;
    }));
  } catch { /* the browser or the runtime may be away */ }
}
if (!detached || detachedCdp) setInterval(refreshTabs, 5000);

// ---------- Source 2: what Aura's browser shows (a read of her pinned page) ----------
let viewBusy = false, lastFrameUrl = null, lastFrameAt = 0;
async function refreshBrowserView() {
  const h = holos.get('browser');
  if ((!h && !detachedCdp) || viewBusy || document.hidden) return;
  viewBusy = true; lastFrameAt = Date.now();
  try {
    const res = await fetch('/api/aura/browser/live-frame', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    const img = h?.el.querySelector('.holo-view img'), cap = detachedCdp ? $('inspectionStatus') : h.el.querySelector('.holo-view .cap');
    if (res.ok && res.headers.get('content-type')?.includes('image/png')) {
      const url = URL.createObjectURL(await res.blob());
      if (img) img.src = url;
      if (!$('viewer').hidden) $('viewerImg').src = url;
      if (lastFrameUrl) URL.revokeObjectURL(lastFrameUrl);
      lastFrameUrl = url;
      cap.textContent = '';
    } else {
      const body = await res.json().catch(() => ({}));
      cap.textContent = 'No frame: ' + (body.error || res.status);
    }
  } catch {
    if (detachedCdp) $('inspectionStatus').textContent = 'CDP connection unavailable.';
  } finally { viewBusy = false; }
}
// Live while it is shown large or in focus, slow otherwise.
if (!detached || detachedCdp) setInterval(() => {
  if (detachedCdp) return void refreshBrowserView();
  const h = holos.get('browser'); if (!h || document.hidden) return;
  if (!$('viewer').hidden || h.el.classList.contains('focus') || Date.now() - lastFrameAt > 6000) refreshBrowserView();
}, 1500);
function openViewer() { $('viewer').hidden = false; syncWorkBudget(); refreshBrowserView(); }
function closeViewer() { if (!detachedCdp) { $('viewer').hidden = true; syncWorkBudget(); } }
$('viewerClose').addEventListener('click', closeViewer);
$('viewer').addEventListener('click', e => { if (e.target === $('viewer')) closeViewer(); });
addEventListener('keydown', e => { if (e.key === 'Escape') closeViewer(); });
// A real window: the page Aura is on, opened in the operator's own browser (her session stays hers).
async function openRealWindow() {
  const popup = window.open('about:blank', '_blank', 'popup,width=1000,height=720');
  if (!popup) {
    (detachedCdp ? $('inspectionStatus') : $('voiceNote')).textContent = 'Your browser blocked the page window.';
    if (!detachedCdp) note('Your browser blocked the page window.');
    return;
  }
  popup.opener = null;
  try {
    const page = await (await fetch('/api/aura/browser/page', { cache: 'no-store', signal: AbortSignal.timeout(10000) })).json();
    if (!page?.url || !/^https?:\/\//.test(page.url)) throw Error('BROWSER_PAGE_UNAVAILABLE');
    if (!popup.closed) popup.location.replace(page.url);
  } catch {
    popup.close();
    if (detachedCdp) $('inspectionStatus').textContent = 'The page Aura is on could not be read.';
    else note('The page Aura is on could not be read.');
  }
}
$('viewerOpen').addEventListener('click', openRealWindow);

// ---------- Source 3: the live mission stream (Aura's plan and steps) ----------
function connectLive() {
  const es = new EventSource('/api/aura/workbench/live');
  let warm = false, lastLook = 0;
  const seen = new Set();
  const detachedList = detachedLive ? document.createElement('ol') : null;
  if (detachedList) {
    detachedList.className = 'terminal-transcript';
    $('inspectionBody').append(detachedList);
    $('inspectionStatus').textContent = 'Connecting…';
  }
  es.onopen = () => { if (detachedLive) $('inspectionStatus').textContent = 'Waiting for activity'; };
  es.addEventListener('observation', e => {
    $('liveDot').classList.add('live');
    let data; try { data = JSON.parse(e.data); } catch { return; }
    const events = Array.isArray(data.events) ? data.events : [];
    const replay = !warm; warm = true; // the first frame replays recent history: it fills the panel quietly
    for (const ev of replay ? events.slice(-20) : events) {
      const id = ev.id || JSON.stringify([ev.at, ev.type, ev.text]);
      if (seen.has(id)) continue;
      seen.add(id);
      if (seen.size > 240) seen.delete(seen.values().next().value);
      const text = String(ev.text || ev.title || ev.type || '').slice(0, 2000);
      if (!text) continue;
      const tone = /FAIL|BLOCK/i.test(ev.type) ? 'fail' : /RESULT|DONE|VERIFIED/i.test(ev.type) ? 'ok' : '';
      if (detachedList) {
        activityRow(detachedList, text, tone, ev.at);
        while (detachedList.children.length > 80) detachedList.firstElementChild.remove();
        $('inspectionStatus').textContent = 'Connected · observed activity';
      } else {
        addLine('tools', text, tone, { max: 30, quiet: true, at: ev.at });
        if (!replay) {
          const look = Date.now() - lastLook > 4500;
          activate('tools', { look });
          if (look) lastLook = Date.now();
          $('auraLine').textContent = readableEvent(text, 120);
          aura.pulse(0.2);
          refreshBoard();
        }
      }
    }
  });
  es.onerror = () => {
    $('liveDot').classList.remove('live');
    if (detachedLive) $('inspectionStatus').textContent = 'Live connection unavailable · reconnecting';
  };
}

// ---------- The model Aura thinks with: the same shared choice the IDE sets (POST /api/aura/model) ----------
const modelLabel = c => c ? `${c.provider} / ${String(c.model || '').replace(/^models\//, '')}` : 'no model chosen';
let modelChoices = [], currentModel = null;
async function header() {
  try {
    const p = await (await fetch('/api/aura/model', { cache: 'no-store' })).json();
    const plan = await fetch('/api/aura/workbench/chatgpt-plan', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
    // The ChatGPT plan, when turned on for chat, answers instead of the shared model choice.
    currentModel = plan?.connected && plan.use?.enabled ? { provider: 'chatgpt-plan', model: plan.use.model } : p?.choice || null;
    modelChoices = (p?.choices || []).filter(c => c.usable && Array.isArray(c.models) && c.models.length);
    $('auraModel').textContent = modelLabel(currentModel);
    $('modelBtn').textContent = 'Model: ' + (currentModel ? String(currentModel.model).replace(/^models\//, '').slice(0, 28) : 'none');
    $('status').textContent = 'Connected';
  } catch { $('status').textContent = 'Runtime not reachable'; }
}
function fillModels(provider, model) {
  const sel = $('modelProvider'), names = $('modelName');
  sel.replaceChildren(...modelChoices.map(c => new Option(c.label || c.provider, c.provider, false, c.provider === provider)));
  const chosen = modelChoices.find(c => c.provider === sel.value) || modelChoices[0];
  names.replaceChildren(...(chosen?.models || []).map(m => new Option(String(m).replace(/^models\//, ''), m, false, m === model)));
}
$('modelBtn').addEventListener('click', async () => {
  const pop = $('modelPop'), open = pop.hidden;
  pop.hidden = !open; $('modelBtn').setAttribute('aria-expanded', String(open));
  if (open) { await header(); fillModels(currentModel?.provider, currentModel?.model); $('modelState').textContent = modelLabel(currentModel); }
});
$('modelProvider').addEventListener('change', () => fillModels($('modelProvider').value, null));
$('modelUse').addEventListener('click', async () => {
  const provider = $('modelProvider').value, model = $('modelName').value;
  if (!provider || !model) return;
  $('modelUse').disabled = true; $('modelState').textContent = 'Checking that it answers…';
  try {
    const res = await fetch('/api/aura/model', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider, model }), signal: AbortSignal.timeout(40000) });
    const r = await res.json().catch(() => ({}));
    if (!res.ok || r.success === false || r.choice?.model !== model) throw new Error(String(r?.probe?.error || r?.error || 'not confirmed').slice(0, 120));
    $('modelState').textContent = 'Active: ' + modelLabel(r.choice);
    await header();
    message('system', `Aura now thinks with ${modelLabel(r.choice)}.`);
  } catch (error) { $('modelState').textContent = 'Not switched: ' + (error?.message || error); }
  finally { $('modelUse').disabled = false; }
});
addEventListener('click', e => { if (!$('modelPop').hidden && !e.target.closest('.model-box')) { $('modelPop').hidden = true; $('modelBtn').setAttribute('aria-expanded', 'false'); } });

// ---------- The IDE beside Aura (same origin, local only) ----------
const savedSplit = (() => { try { return Number(localStorage.getItem('jaco.stage.split')) || 0; } catch { return 0; } })();
if (savedSplit >= 320) document.documentElement.style.setProperty('--split', savedSplit + 'px');
function setIde(open) {
  if ($('idePane').hidden === !open) return;
  if (open) aura.setCompact(true);
  $('idePane').hidden = !open; document.body.classList.toggle('split', open);
  $('ideToggle').setAttribute('aria-pressed', String(open));
  $('ideToggle').textContent = open ? 'Full Aura' : 'Open IDE';
  if (!open) aura.setCompact(false);
  if (open && !$('ideFrame').src) $('ideFrame').src = '/ide?view=code';
}
$('ideToggle').addEventListener('click', () => setIde($('idePane').hidden));
$('ideClose').addEventListener('click', () => setIde(false));
$('ideResize').addEventListener('pointerdown', e => {
  e.preventDefault(); document.body.classList.add('resizing'); $('ideResize').setPointerCapture(e.pointerId);
  const move = ev => {
    const width = Math.max(innerWidth / 2, Math.min(innerWidth - 320, innerWidth - ev.clientX));
    document.documentElement.style.setProperty('--split', width + 'px');
  };
  const up = () => {
    document.body.classList.remove('resizing');
    $('ideResize').removeEventListener('pointermove', move); $('ideResize').removeEventListener('pointerup', up);
    try { localStorage.setItem('jaco.stage.split', String(parseInt(getComputedStyle(document.documentElement).getPropertyValue('--split')) || 0)); } catch { /* storage unavailable */ }
  };
  $('ideResize').addEventListener('pointermove', move); $('ideResize').addEventListener('pointerup', up);
});

if (detached) {
  document.body.classList.add('detached-work');
  $('inspection').hidden = false;
  $('inspectionTitle').textContent = detachedLive ? 'Aura · Live activity' : detachedCdp ? 'Aura · CDP' : 'Terminal · ' + detachedTerminal;
  document.title = $('inspectionTitle').textContent;
  if (detachedCdp) {
    const tabs = document.createElement('div');
    tabs.className = 'inspection-tabs tabs'; tabs.id = 'inspectionTabs';
    $('inspectionBody').append(tabs, $('viewer'));
    $('viewerClose').hidden = true;
    openViewer();
    refreshTabs();
  } else if (detachedLive) connectLive();
  else pollTerminals();
} else {
  $('workMenu').addEventListener('toggle', syncWorkBudget);
  $('remoteWindow').addEventListener('click', () => {
    remoteBudget = true;
    $('remoteDone').hidden = false;
    syncWorkBudget();
    window.open(GOOGLE_REMOTE_URL, 'jaco-google-remote', 'popup,width=1180,height=780,noopener');
  });
  $('remoteDone').addEventListener('click', () => {
    remoteBudget = false;
    $('remoteDone').hidden = true;
    syncWorkBudget();
  });
  $('cdpWindow').addEventListener('click', () => openWorkWindow('cdp'));
  $('liveWindow').addEventListener('click', () => openWorkWindow('live'));
  setInterval(syncWorkBudget, 2000);
  holo('mission'); holo('tools');
  addEventListener('jaco:model-changed', () => void header());
  header(); loadHistory(); pollTerminals(); pollCalls(); connectLive(); refreshBoard(); void initSetup();
  $('input').focus();
}
