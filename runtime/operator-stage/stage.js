// Aura Operator Stage: Aura in the middle and the conversation as the focus. Beside her, glass holograms of
// what she works with: the strategy board, her browser and the tools she calls. A panel lights up blue while she
// uses it or talks about it, then fades; she looks at it, then back at the operator. Everything shown comes from
// real runtime receipts (MCP call log, live mission stream, gameboard, browser frames) and the IDE's chat session.
import { GOOGLE_REMOTE_URL, stageIdeIntent, workspaceReplyText } from '/vendor/workspace-actions.mjs';
import { createPerformancePlan, createCueGate } from '/vendor/auraPerformance.mjs';
import { analyzeAuraSpeech } from '/vendor/auraSpeechAnalysis.mjs';
import { pcmSamples, recognitionText, createSpeechTurn } from '/vendor/speech-parts.mjs';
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
    .then(instance => { if (($('orb').dataset.avatarVersion === 'V31' || $('orb').dataset.avatarVersion === 'V39.1')) document.body.classList.add('full-body'); return instance; })
    .then(instance => { rig = instance; rig.setSuspended(compact); rig.setEconomy(economy); rig.setState(state); })
    .catch(error => { console.warn('Aura rig unavailable, using particle fallback:', error?.message || error); fallback ??= particleOrb(); fallback.setSuspended(compact); fallback.setEconomy(economy); });
  return {
    setWorkView(on) { state.workView = on; rig?.setState({workView:on}); },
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


// Presentation state is independent of task execution; only observed activity opens the work view.
let sceneMode = 'talk', lastConversationAt = Date.now(), lastWorkAt = 0, lastAnnouncementAt = 0;
let lastOperatorAt=Date.now(),presenceArmed=false,presenceStep=0,lastPresenceAt=0,pendingWorkAt=0,lastAutoWorkAt=0;
function operatorActivity(){lastOperatorAt=Date.now();presenceArmed=true;presenceStep=0;lastPresenceAt=0;markConversation();}
function presenceTick(){
  if(detached||document.hidden||!$('proactiveAura')?.checked||!presenceArmed||busy||chatTurnActive||voice.speaking||speechTurn?.active||$('input').value.trim())return;
  const now=Date.now(),quiet=now-Math.max(lastConversationAt,lastOperatorAt);
  if(pendingWorkAt&&now-pendingWorkAt<30000&&now-lastAutoWorkAt>60000&&quiet>7000){
    lastAutoWorkAt=now;pendingWorkAt=0;
    showWork();expand('tools');
    const panel=holo('tools')?.el;if(panel){aura.lookAt(panel,2400,true);aura.present(panel);}
    if(presenceStep===0&&now-lastPresenceAt>60000){presenceStep=1;presenceSay('Jag visar senaste arbetet i terminalen.');}
    return;
  }
  if(presenceStep===0&&quiet>=90000){presenceStep=1;presenceSay('Är det något mer du undrar över?');}
  else if(presenceStep===1&&now-lastPresenceAt>=300000&&quiet>=300000){presenceStep=2;presenceSay('Är du kvar?');}
}
function presenceSay(text){
  lastPresenceAt=Date.now();
  message('assistant',text,'');
  history.push({role:'assistant',content:text});
  api('/api/aura/chat/session/messages',{id:crypto.randomUUID(),role:'assistant',content:text}).catch(()=>{});
  if(voice.on)void voice.speak(createPerformancePlan(text,{enabled:false}));
  else if(!$('textReplies').checked){$('textReplies').checked=true;$('textReplies').dispatchEvent(new Event('change'));}
}
let presentedTerminal = 'tools';
let workLayoutPinned=true;
try{workLayoutPinned=localStorage.getItem('jaco.stage.layout')!=='talk';}catch{}
const presentationText = 'Jag visar nu terminalen. Där kan du enklare se vad jag gör.';
function setSceneMode(mode) {
  if (detached) return;
  if (sceneMode === mode && document.body.dataset.sceneMode === mode) return;
  sceneMode = mode; document.body.dataset.sceneMode = mode;
  if (mode === 'talk') for (const h of holos.values()) { const rail = PANELS[h.id]?.rail; if (rail && h.el.parentElement !== $(rail)) $(rail).append(h.el); }
  else selectWorkTerminal(presentedTerminal);
  $('workFocusBtn').setAttribute('aria-pressed', String(mode !== 'talk'));
  document.getElementById('workFocusBtn').textContent=mode==='talk'?'Show work':'Conversation';
  aura.setWorkView(mode !== 'talk');
  if (mode === 'showwork') { aura.motion('return'); aura.lookAt(holo(presentedTerminal).el, 2500, true); }
}
function selectWorkTerminal(id) {
  if (!PANELS[id]) id = 'tools';
  presentedTerminal = id;
  for (const h of holos.values()) { const rail = PANELS[h.id]?.rail; if (h.id !== id && rail && h.el.parentElement !== $(rail)) $(rail).append(h.el); }
  for (const h of holos.values()) h.el.classList.toggle('work-primary', h.id === id);
  const selected = holo(id).el; selected.classList.add('work-primary');
  if (sceneMode !== 'talk' && selected.parentElement !== $('railRight')) $('railRight').append(selected);
}
function markConversation() {
  lastConversationAt = Date.now(); if(!workLayoutPinned)setSceneMode('talk');
}
function showWork({ announce = false } = {}) {
  if (document.body.classList.contains('split') || document.hidden) return;
  selectWorkTerminal(presentedTerminal);
  setSceneMode('showwork');
  if (announce && Date.now() - lastAnnouncementAt > 60000) {
    lastAnnouncementAt = Date.now();
    message('system', presentationText);
    if (voice.on && !chatTurnActive && !busy && !voice.speaking) {
      void voice.speak({text:presentationText,parts:[{text:presentationText,cues:[]}]});
    }
  }
}
function observeWork(id) {
  lastWorkAt = Date.now();
  if (id.startsWith('term:')) selectWorkTerminal(id);
  else if (!holos.has(presentedTerminal)) selectWorkTerminal('tools');
}
function updateScene() {
  if (document.hidden || document.body.classList.contains('split') || !workLayoutPinned) return;
  if (voice.speaking) { lastConversationAt=Date.now(); return; }
  if (busy && sceneMode === 'talk' && Date.now() - lastWorkAt >= 20000) return;
  if (sceneMode === 'talk' && Date.now() - lastConversationAt >= 8000) {
    if (Date.now() - lastWorkAt < 20000) showWork({announce:true});
    else { selectWorkTerminal(presentedTerminal); setSceneMode('idle'); }
  } else if (sceneMode === 'idle' && Date.now()-lastConversationAt>=8000 && Date.now() - lastWorkAt < 20000) showWork({announce:true});
  else if (sceneMode === 'showwork' && Date.now() - lastWorkAt >= 20000 && !voice.speaking) setSceneMode('idle');
}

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
    setWorkView(on) { state.workView = on; rig?.setState({workView:on}); },
    setEconomy(on) { economy = on; },
    setSuspended(on) {
      if (on) { cancelAnimationFrame(raf); raf = 0; }
      else if (!raf) frame();
    },
  };
}

// ---------- Holograms beside Aura ----------
const PANELS = {
  mission: { title: 'Gameboard', rail: 'railLeft', board: true },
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
    if (e.target.closest('.term-controls')) return;
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'enlarge') return openViewer();
    if (a === 'cdp') return openWorkWindow('cdp');
    if (a === 'terminal') return id === 'tools' ? openWorkWindow('live') : openWorkWindow('terminal', id.slice(5));
    el.classList.contains('focus') ? unfocus(id) : focus([id], { by: 'operator' });
  });
  el.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); el.click(); } });
  holos.set(id, h);
  if (isTerminal || id === 'tools') mountTerminalControls(h);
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
  const body=h.el.querySelector('.holo-body');if(id==='tools'&&body.dataset.follow!=='false')body.scrollTop=body.scrollHeight;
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
  if (!plan?.nodes?.length) { host.replaceChildren(); boardKey = ''; h.none.hidden = false; return; }
  const key = JSON.stringify([plan.identity, plan.objective, plan.nodes.map(n => [n.identity, n.title, n.status]), subs]);
  if (key === boardKey) return;
  boardKey = key;
  const nodes = plan.nodes;
  const completed = nodes.filter(n => ['VERIFIED', 'DONE'].includes(n.status)).length;
  const node = (tag, cls, value) => {
    const el = document.createElement(tag); el.className = cls;
    if (value !== undefined) el.textContent = String(value);
    return el;
  };
  const objective = node('div', 'board-objective', plan.objective || 'Current mission');
  const summary = node('div', 'board-summary', completed + ' / ' + nodes.length + ' completed');
  const progress = document.createElement('progress'); progress.className = 'board-progress';
  progress.max = nodes.length; progress.value = completed; progress.setAttribute('aria-label', 'Mission steps completed');
  const list = node('div', 'board-steps'); list.setAttribute('role', 'list');
  const seenRunning = nodes.findIndex(n => n.status === 'RUNNING');
  nodes.forEach((n, i) => {
    const status = String(n.status || 'PENDING').toUpperCase();
    const row = node('div', 'board-step'); row.dataset.state = status; row.setAttribute('role', 'listitem');
    if (status === 'RUNNING') row.setAttribute('aria-current', 'step');
    row.append(node('span', 'board-marker', ''), node('span', 'board-step-title', n.title || n.identity || 'Step ' + (i + 1)), node('span', 'board-state', status.toLowerCase().replace(/_/g, ' ')));
    list.append(row);
    if (i === seenRunning && subs.length) {
      const details = node('div', 'board-actions');
      for (const s of subs) details.append(node('div', 'board-action', s));
      list.append(details);
    }
  });
  const previousScroll = host.scrollTop;
  host.replaceChildren(objective, summary, progress, list);
  host.scrollTop = previousScroll;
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
// A request for work rather than conversation (Swedish and English imperatives and work nouns).
const WORK_REQUEST = /(?:^|[^\p{L}])(gör|fixa|bygg|skapa|skriv|koda|ändra|starta|stoppa|kör|öppna|sök|hitta|installera|testa|uppdatera|ta bort|radera|skicka|ladda|deploya|merga|commita|pusha|kolla|undersök|analysera|implementera|reparera|påbörja|börja|fortsätt|genomför|utför|do|fix|build|create|write|code|change|start|stop|run|open|search|find|install|test|update|delete|send|deploy|merge|commit|push|check|investigate|analy[sz]e|implement|repair)(?![\p{L}])/iu;
// A question about what she is doing is conversation, even with a work verb in it.
const QUESTION = /^\s*(vad|hur|varför|när|vem|vilken|vilket|what|how|why|when|who|which)(?![\p{L}])/iu;
const log = $('log');
const history = [];
function atBottom() { return log.scrollHeight - log.scrollTop - log.clientHeight < 80; }
function message(role, content, meta = '') {
  // Older history can contain an echoed runtime envelope instead of an assistant reply.
  if (role === 'assistant' && /^(?:\*\*)?WORKSPACE_AND_TOOL_CONTEXT\b/.test(content.trimStart())
      && /^TOOL_TRANSCRIPT\b/m.test(content)) {
    content = 'Aura had no reply to display for this turn.';
  }
  if (role === 'assistant' && !document.hidden) markConversation();
  const stick = atBottom();
  const el = document.createElement('div'); el.className = 'msg ' + role;
  if (role === 'assistant' || role === 'user') for (const part of richSegments(content)) {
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
const stored = (key,def=false) => { try { const v=localStorage.getItem(key);return v===null?def:v==='1'; } catch { return def; } };
const store = (key, on) => { try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* storage unavailable */ } };
const voice = (() => {
  let readAloud = stored('jaco.stage.voice',true), current = null, recentPlayback = '', recentUntil = 0;
  const rememberPlayback = handle => { if(handle?.text){recentPlayback=handle.text;recentUntil=Date.now()+1800;} };
  const show = () => { $('voice').checked=readAloud; $('voice').setAttribute('aria-pressed',String(readAloud)); };
  let engine='gemini';try{const e=localStorage.getItem('jaco.stage.voiceEngine');if(['neural','gemini','piper','browser'].includes(e))engine=e;}catch{}
  $('voiceEngine').value=engine;$('voiceEngine').addEventListener('change',()=>{engine=$('voiceEngine').value;try{localStorage.setItem('jaco.stage.voiceEngine',engine);}catch{}});
  const showText=()=>{log.dataset.textReplies=String($('textReplies').checked);store('jaco.stage.textReplies',$('textReplies').checked);};
  $('textReplies').checked=stored('jaco.stage.textReplies',true);
  if(!readAloud&&!$('textReplies').checked)$('textReplies').checked=true;
  $('textReplies').addEventListener('change',()=>{if(!$('textReplies').checked&&!readAloud){$('textReplies').checked=true;}showText();});showText();
  $('stopVoice').addEventListener('click',()=>{stop();listen();queueMicrotask(drainChatQueue);});
  const revealText=()=>{const replies=log.querySelectorAll('.msg.assistant:not(.thinking)');replies[replies.length-1]?.classList.add('voice-failed');};
  show();
  function stop() { const c = current; rememberPlayback(c); current = null; try { c?.cancel(); } catch { /* already stopped */ } aura.voice(null);aura.clearPresentation(); }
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
    if(!readAloud||current)return;
    const {text,parts}=plan;if(!parts.length)return;
    const lang = /[åäö]|\b(och|jag|det|är|inte|du|har)\b/i.test(text) ? 'sv-SE' : 'en-US';
    const controller = new AbortController(), audio = new Audio(), urls = [];
    let generation=0,index=0;
    const gate=createCueGate(onCue),token=gate.begin();
    const clear=()=>{generation++;aura.speechPlayback(null,null);};
    const cue=()=>gate.play(token,index,parts[index]?.cues);
    const handle = { text, onCancel:[], cancel() { gate.cancel();controller.abort(); audio.pause(); clear();this.onCancel.forEach(f=>f());urls.forEach(u => URL.revokeObjectURL(u)); } };
    current = handle;
    // Keep recognition available during playback. Its transcript echo guard and
    // the serialized chat queue prevent replay from becoming another chat turn.
    listen();
    const synth = part => fetch('/api/aura/voice/speak', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ text: part, lang, engine }) })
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
      if(engine==='browser'){
        const service=window.speechSynthesis;
        if(!service||!window.SpeechSynthesisUtterance)throw Error('SYSTEM_VOICE_UNAVAILABLE');
        const available=service.getVoices();
        const swedish=available.filter(v=>v.lang.toLowerCase().startsWith(lang.slice(0,2)));
        const chosen=swedish.find(v=>/sofie|hillevi|alva|astrid|female/i.test(v.name))||swedish[0];
        if(!chosen)throw Error('SYSTEM_VOICE_LANGUAGE_MISSING');
        handle.onCancel.push(()=>service.cancel());
        for(index=0;index<parts.length;index++){
          if(current!==handle)return;
          await new Promise((ok,no)=>{
            const utterance=new SpeechSynthesisUtterance(parts[index].text);utterance.lang=lang;utterance.voice=chosen;utterance.rate=1;
            const cancel=()=>finish(Error('VOICE_CANCELLED'));
            const finish=err=>{controller.signal.removeEventListener('abort',cancel);err?no(err):ok();};
            controller.signal.addEventListener('abort',cancel,{once:true});
            utterance.onstart=()=>{aura.voice(null,true);cue();};
            utterance.onend=()=>finish();utterance.onerror=e=>finish(Error(e.error||'SYSTEM_VOICE_ERROR'));
            service.speak(utterance);
          });
        }
        return;
      }
      // A local/offline selection must never silently use the old server's cloud default.
      if(engine!=='gemini'){
        const capabilities=await fetch('/api/aura/voice/engines',{cache:'no-store',signal:controller.signal}).then(r=>r.ok?r.json():null).catch(()=>null);
        if(!capabilities?.explicitSelection)throw Error('VOICE_ENGINE_REQUIRES_RUNTIME_RESTART');
        if(capabilities.engines?.[engine]===false)throw Error('VOICE_ENGINE_NOT_CONFIGURED');
      }
      // Keep streamed voice on the legacy view; V31 and explicit cues use measured PCM and actual audio-clock timing.
      const from = engine==='gemini'&&!['V31','V39.1'].includes($('orb').dataset.avatarVersion)&&!parts.some(p=>p.cues?.length)?await speakStreamed(parts.map(p=>p.text),lang,handle,controller):0;
      if(current!==handle||from>=parts.length)return;
      let next = synth(parts[from].text);
      for (let i = from; i < parts.length; i++) {
        const part = await next; if (current !== handle) return;
        index=i;aura.expression('neutral');
        if (i + 1 < parts.length) { next = synth(parts[i + 1].text); next.catch(() => {}); }
        await play(part); if (current !== handle) return;
      }
    } catch (error) { if (!controller.signal.aborted) {revealText();note('Rösten kunde inte spelas upp. Textsvaret finns kvar.');} }
    finally { if (current === handle) {gate.cancel();rememberPlayback(handle);current=null;clear();handle.onCancel.forEach(f=>f());aura.voice(null);aura.clearPresentation();urls.forEach(u => URL.revokeObjectURL(u));} listen();queueMicrotask(drainChatQueue); }
  }
  $('voice').addEventListener('change', () => {readAloud=$('voice').checked;store('jaco.stage.voice',readAloud);show();if(!readAloud){if(!$('textReplies').checked){$('textReplies').checked=true;showText();}stop();listen();queueMicrotask(drainChatQueue);}});
  return { speak, stop, get on() { return readAloud; }, set on(v) { readAloud = v; store('jaco.stage.voice', v); show(); }, get speaking() { return Boolean(current); }, get playbackText() { return current?.text || (Date.now()<recentUntil?recentPlayback:""); } };
})();

// Conversation: listen, send after a short pause, hear her answer, listen again. Browser speech recognition;
// in Chrome it is Google's service, so the words leave this computer (the same note the IDE portrait gives).
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let talking = false, recognition = null, speechTurn = null, quickEnds = 0, busy = false;
let queuedSpeech = [], chatTurnActive = false;
if (!Recognition) { $('talk').disabled = true; $('talk').title = 'This browser has no speech recognition'; }
function stopListening() {
  const r = recognition; recognition = null;
  speechTurn?.cancel(); speechTurn=null;
  try { r?.abort(); } catch { /* already stopped */ }
  $('talk').classList.remove('listening'); aura.listening(false);
}
function submitSpoken(text) {
  if(!talking || !text) return;
  void send(text);
}
function listen() {
  if (!talking || !Recognition || recognition || document.hidden) return;
  const r = new Recognition(); recognition = r;
  r.lang = 'sv-SE'; r.continuous = true; r.interimResults = true;
  const startedAt = Date.now();
  const turn = createSpeechTurn({
    onStart:()=>{operatorActivity();},
    onText:text=>{if(text)note('Hört: '+text);},
    onSubmit:text=>{
      if(recognition!==r)return;
      stopListening();
      submitSpoken(text);
      if(talking)setTimeout(listen,100);
    }
  });
  speechTurn=turn;
  r.onspeechstart=()=>{if(recognition===r){markConversation();turn.speechStart();}};
  r.onresult=e=>{
    if(recognition!==r)return;
    turn.result(recognitionText(e.results),voice.playbackText,{final:Array.from(e.results||[]).every(result=>result.isFinal===true)});
  };
  r.onerror = e => {
    if (recognition !== r || e.error === 'no-speech' || e.error === 'aborted') return;
    note(e.error === 'not-allowed' ? 'The microphone is blocked for this page. Allow it in the address bar and press Talk again.' : 'Listening failed ('+e.error+').');
    setTalking(false);
  };
  r.onend=()=>{
    if(recognition!==r)return;
    if(turn.active){turn.finish();if(recognition!==r)return;}
    stopListening();
    quickEnds = Date.now() - startedAt < 800 ? quickEnds + 1 : 0;
    if (quickEnds >= 3) { note('Listening stopped: the microphone did not stay open.'); setTalking(false); return; }
    setTimeout(listen,300);
  };
  try { r.start(); $('talk').classList.add('listening'); aura.listening(true); }
  catch { stopListening(); }
}
// Request microphone access on the first explicit Talk action.
async function askMicrophone() {
  if (!Recognition || !navigator.mediaDevices?.getUserMedia) return false;
  try { if ((await navigator.permissions?.query({ name: 'microphone' }))?.state === 'granted') return true; } catch { /* no permissions API */ }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: {echoCancellation:true,noiseSuppression:true,autoGainControl:true} });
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
// The microphone is requested only when the operator starts Talk.
async function setTalking(on) {
  talking = on; $('talk').checked=on; $('talk').setAttribute('aria-pressed', String(on));
  if (!on) { stopListening(); return; }
  if (!await askMicrophone()) { talking = false; $('talk').checked=false; $('talk').setAttribute('aria-pressed', 'false'); return; }
  if(!talking)return;
  note('Listening. Speech recognition in Chrome uses Google\'s service.'); quickEnds = 0; listen();
}
$('talk').addEventListener('click', () => setTalking(!talking));
document.addEventListener('visibilitychange', () => { if (!detached) { if (document.hidden) { stopListening(); } else listen(); } });

function drainChatQueue(){if(!chatTurnActive&&!voice.speaking&&queuedSpeech.length)void send(queuedSpeech.shift());}
async function send(text){
  operatorActivity();
  if(chatTurnActive||voice.speaking){queuedSpeech.push(text);note('Meddelandet ligger i kö.');return;}
  chatTurnActive=true;
  try{await runChatTurn(text);}finally{chatTurnActive=false;drainChatQueue();listen();}
}
async function runChatTurn(text) {
  markConversation();
  const ideIntent = stageIdeIntent(text);
  if (ideIntent) setIde(true);
  if (ideIntent === 'open') { listen(); return; }
  busy = true; $('send').disabled = false; aura.hold(true); unfocus(); listen();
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
      // Conversation is answered directly with read-only tools and at most two tool rounds; a request to do
      // something gets the full action mode (operator 2026-11-30: replies were slow).
      message: text, ...(WORK_REQUEST.test(text) && !QUESTION.test(text) ? { interactionMode: 'action' } : { interactionMode: 'question', maxToolRounds: 2 }),
      connectedSession: { id, source: 'Aura Operator Stage' },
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
  if(answer&&plan){
    if(voice.on){listen();await voice.speak(plan,perform);}
    else for(const cue of (plan.parts.find(p=>p.cues.some(c=>c.type==='motion'))||plan.parts[0])?.cues||[])perform(cue);
  }
  lastConversationAt = Date.now();
  listen();
}
for(const button of document.querySelectorAll('[data-motion-feedback]'))button.addEventListener('click',async()=>{
  const status=$('motionStyleStatus');button.disabled=true;
  try{status.textContent=await aura.motionStyle(button.dataset.motionFeedback)?'Style saved':'Style unavailable';}finally{button.disabled=false;}
});
$('composer').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('input').value.trim(); if (!text) return;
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
      observeWork('tools');
      if(ok)pendingWorkAt=Date.now();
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

function terminalReceiptView(host, terminal, {limit=12}={}) {
  const follow=host.dataset.follow!=='false';
  const scroll=host.scrollTop;
  const entries=Array.isArray(terminal?.entries)?terminal.entries:[];
  const frag=document.createDocumentFragment();
  for(const entry of entries.slice(-limit)){
    const card=document.createElement('section'); card.className='term-receipt';
    const meta=document.createElement('div');meta.className='term-receipt-meta';
    const status=document.createElement('span');status.className='term-result';
    status.dataset.outcome=entry.ok===true?'ok':entry.ok===false?'fail':'unknown';
    status.textContent=entry.ok===true?'Completed':entry.ok===false?'Failed':'Unknown';
    const clock=document.createElement('time');const when=new Date(entry.at);
    clock.textContent=Number.isFinite(when.getTime())?when.toLocaleTimeString('sv-SE'):'';
    meta.append(status,clock);
    const command=document.createElement('div');command.className='term-command';
    colourLine(command,'$ '+String(entry.command??'').slice(0,8000));
    const output=document.createElement('pre');output.className='term-output';
    const raw=String(entry.output??'');const lines=raw.split('\n');
    const clipped=lines.slice(0,120).join('\n').slice(0,16000);
    output.textContent=clipped||'(No output recorded)';
    if(clipped.length<raw.length)output.textContent+='\n[Output limited in this view]';
    card.append(meta,command,output);frag.append(card);
  }
  if(entries.length>limit){const hint=document.createElement('div');hint.className='term-limit';hint.textContent='Showing '+limit+' of '+entries.length+' recorded commands';frag.prepend(hint);}
  host.replaceChildren(frag);
  host.scrollTop=follow?host.scrollHeight:scroll;
}
function mountTerminalControls(h) {
  const head=h.el.querySelector('.holo-head');
  const controls=document.createElement('div');controls.className='term-controls';
  const choose=document.createElement('select');choose.className='term-select';choose.setAttribute('aria-label','Select terminal');
  const follow=document.createElement('button');follow.type='button';follow.textContent='Follow';follow.setAttribute('aria-pressed','true');
  follow.addEventListener('click',e=>{e.stopPropagation();const on=follow.getAttribute('aria-pressed')!=='true';follow.setAttribute('aria-pressed',String(on));const body=h.el.querySelector('.holo-body');body.dataset.follow=String(on);if(on)body.scrollTop=body.scrollHeight;});
  choose.addEventListener('click',e=>e.stopPropagation());
  choose.addEventListener('change',()=>{workLayoutPinned=true;try{localStorage.setItem('jaco.stage.layout','work');}catch{}selectWorkTerminal(choose.value);showWork();});
  const copy=document.createElement('button');copy.type='button';copy.textContent='Copy';
  copy.addEventListener('click',async e=>{e.stopPropagation();try{await navigator.clipboard.writeText(h.el.querySelector('.holo-body').innerText);copy.textContent='Copied';}catch{copy.textContent='Copy failed';}setTimeout(()=>copy.textContent='Copy',1500);});
  controls.append(choose,follow,copy);head.after(controls);
  h.select=choose; refreshTerminalChoices();
}
function refreshTerminalChoices(){
  const ids=['tools',...Array.from(holos.keys()).filter(id=>id.startsWith('term:'))];
  for(const h of holos.values()){
    if(!h.select)continue;
    const key=JSON.stringify(ids);if(h.select.dataset.key!==key){h.select.dataset.key=key;h.select.replaceChildren(...ids.map(id=>new Option(id==='tools'?'Live activity':id.slice(5),id)));}
    h.select.value=h.id;
  }
}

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
  const key = terminal ? JSON.stringify(terminal.entries.slice(-12)) : '';
  if (host.dataset.transcript === key) return;
  host.dataset.transcript = key;
  const list = document.createElement('div'); list.className = 'terminal-transcript';
  terminalReceiptView(list, terminal);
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
      const h = holo(id);
      terminalReceiptView(h.el.querySelector('.holo-body'), t);
      if (!first || Date.now() - Date.parse(stamp) < 20000) { observeWork(id); activate(id); }
    }
    // A window the runtime no longer keeps is closed here too.
    for (const id of [...shownTerminals.keys()]) if (!names.has(id)) { shownTerminals.delete(id); holos.get(id)?.el.remove(); holos.delete(id); delete PANELS[id]; }
    refreshTerminalChoices(); if (!PANELS[presentedTerminal]) selectWorkTerminal('tools');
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
          observeWork('tools');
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
  if (open) {markConversation();aura.setCompact(true);}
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
  holo('mission'); holo('tools'); selectWorkTerminal('tools'); setSceneMode(workLayoutPinned?'idle':'talk');
  document.getElementById('workFocusBtn').addEventListener('click', () => { workLayoutPinned=!workLayoutPinned; try{localStorage.setItem('jaco.stage.layout',workLayoutPinned?'work':'talk');}catch{} if(workLayoutPinned){setSceneMode('idle');}else{setSceneMode('talk');} });
  input.addEventListener('input', operatorActivity);
  talk.addEventListener('click', operatorActivity);
  const initiative=$('proactiveAura');initiative.checked=stored('jaco.stage.initiative',true);
  initiative.addEventListener('change',()=>{store('jaco.stage.initiative',initiative.checked);if(initiative.checked)operatorActivity();});
  setInterval(updateScene, 1000);setInterval(presenceTick,2000);
  addEventListener('jaco:model-changed', () => void header());
  header(); loadHistory(); pollTerminals(); pollCalls(); connectLive(); refreshBoard(); void initSetup();
  $('input').focus();
}
