function desktopText(en,sv){return document.documentElement.lang==='sv'?sv:en;}
try {document.documentElement.lang=localStorage.getItem('jaco:aura:ui-language:v1')==='sv'?'sv':'en';} catch {}
import { buildOperatorConfirmation, assertDecisionReceipt } from '/vendor/operator-approval.mjs';
// Aura Operator Stage: Aura in the middle and the conversation as the focus. Beside her, glass holograms of
// what she works with: the strategy board, her browser and the tools she calls. A panel lights up blue while she
// uses it or talks about it, then fades; she looks at it, then back at the operator. Everything shown comes from
// real runtime receipts (MCP call log, live mission stream, gameboard, browser frames) and the IDE's chat session.
import { GOOGLE_REMOTE_URL, stageIdeIntent, workspaceReplyText, DESKTOP_WORKSPACES_KEY, normalizeDesktopWorkspaces, createDesktopWorkspace, saveDesktopWorkspaceLayout, chooseDesktopPlan, DESKTOP_APPS, focusedWorkspaceUrl, DESKTOP_CONTROL_INSTRUCTION, desktopAppCatalog, parseDesktopCommand, parseDesktopDirectives, validateDesktopWindow, summarizeTaskProgress, providerDesktopStatus, liveGameboardProjection, linkContactState, dedupeProviders } from '/vendor/workspace-actions.mjs';
import { verifiedPlanProgress } from '/vendor/reverseGoalLayout.mjs';
import { makeDesktopTaskButton, desktopTaskButtonState } from '/vendor/desktop-taskbar.mjs';
import '/vendor/aura-button.mjs';
import { createPerformancePlan, createCueGate } from '/vendor/auraPerformance.mjs';
import { analyzeAuraSpeech } from '/vendor/auraSpeechAnalysis.mjs';
import { pcmSamples, recognitionText, createSpeechTurn, createConversationSpeech } from '/vendor/speech-parts.mjs';
import { richSegments, readableEvent, colourTokens, repeatLabel } from '/vendor/stageText.mjs';
import { selectDesktopModel, selectChatGPTPlan, open as openSetup, init as initSetup } from '/setup.js?v=desktop-access-2';
import { parseAuraMissionCommand } from '/vendor/auraChatCommands.mjs';
import { DESKTOP_INIT_TIMEOUT_MS, desktopInitView, runDesktopInit } from '/vendor/desktopInit.mjs';

const $ = id => document.getElementById(id);
let gameboardModule;
function gameboardMark(size=26){
  const mark=document.createElement('span');mark.className='gameboard-mark';mark.style.width=mark.style.height=size+'px';mark.setAttribute('aria-hidden','true');
  const img=document.createElement('img');img.src='/branding/gameboard-v2-fallback.svg';img.alt='';
  const canvas=document.createElement('canvas');canvas.width=canvas.height=Math.min(160,size*2);canvas.style.opacity='0';mark.append(img,canvas);
  // A 2D copy of the approved sphere is visible immediately. Do not start a second
  // WebGL renderer while the larger avatar is being decoded.
  const activate=()=>{if(!canvas.isConnected)return;requestAnimationFrame(()=>{if(!canvas.isConnected)return;(gameboardModule??=import('/vendor/gameboard-mark.mjs')).then(m=>m.attachGameboardMark(canvas)).catch(()=>{});});};
  activate();
  return mark;
}
for(const id of ['startGameboard','taskBoard']){const b=$(id);if(b){b.textContent=desktopText('Intelligence Connect','Intelligens Connect');b.prepend(gameboardMark(20));}}
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const viewQuery = new URLSearchParams(location.search);
const detachedTerminal = viewQuery.get('inspect') === 'terminal' ? (viewQuery.get('name') || '').slice(0, 120) : null;
const detachedCdp = viewQuery.get('inspect') === 'cdp';
const detachedLive = viewQuery.get('inspect') === 'live';
const detached = detachedLive || detachedCdp || detachedTerminal !== null;
const workWindows = new Map();
let gallery = null;
let remoteBudget = false;

// ---------- Aura: her 3D lightform (the IDE portrait's rig) ----------
// She looks at the panel she works in, then back at the operator (eye contact); she does not follow the mouse.
const aura = (() => {
  let rig = null, fallback = null, idle = 0, held = false, gazeTimer = 0, speechGaze = false, compact = false, economy = false;
  const state = { active: false, speaking: false, listening: false, x: 0, y: 0 };
  const apply = () => rig?.setState({ active: state.active, conversation: state.conversation });
  let loading=false,attempt=0,generation=0,retryTimer=0;
  function cameraStatus(status){
    $('aura').dataset.cameraState='off';
    const label=$('auraCameraStatus');if(label)label.textContent=document.documentElement.lang==='en'?({active:'Aura · Working',loading:'Aura · Connecting…',failed:'Aura · Error'})[status]||'Aura · Ready':({active:'Aura · Arbetar',loading:'Aura · Ansluter…',failed:'Aura · Fel',suspended:'Aura · Redo'})[status]||'Aura · Redo';
    $('auraButton')?.setState?.(status==='failed'?'error':status==='loading'?'connecting':status==='active'?'working':'idle');
  }
  function recover(){
    if(compact||attempt>=1)return;
    attempt++;clearTimeout(retryTimer);retryTimer=setTimeout(()=>void bootRig(),1500);
  }
  async function bootRig(){cameraStatus('suspended');}
  return {
    setWorkView(on) { state.workView = on; rig?.setState({workView:on}); },
    setEconomy(on) { economy = on; rig?.setEconomy(on); fallback?.setEconomy(on); },
    retryCamera(){if(loading)return false;attempt=0;void bootRig();return true;},
    isCompact(){return compact;},
    setCompact(on) {
      if($('auraCall')?.open)on=false;
      compact = on;
    },
    pulse(amount = 0.6) {
      fallback?.pulse(amount);
      state.active = true; apply();
      clearTimeout(idle); idle = setTimeout(() => { state.active = held; apply(); }, 4000);
    },
    hold(on) { held = on; state.conversation = on; if (on) state.active = true; else { clearTimeout(idle); idle = setTimeout(() => { state.active = false; apply(); }, 1500); } apply(); fallback?.pulse(on ? 0.5 : 0); },
    voice(stream,playing=Boolean(stream)) { Object.assign(state,{audioSource:stream||null,speaking:playing,...(!playing?{speechPlayback:null}:{})});rig?.setState({audioSource:state.audioSource,speaking:playing,...(!playing?{speechPlayback:null}:{})});fallback?.pulse(playing?.4:0); },
    speechPlayback(audio,timeline){state.speechPlayback=timeline?{audio,timeline}:null;rig?.setState({speechPlayback:state.speechPlayback});},
    motion(action){return rig?.requestMotion(action)===true;},
    async motionStyle(feedback){return (await rig?.motionStyleFeedback(feedback))===true;},
    expression(value){rig?.setState({presentationTone:value});},
    clearPresentation(){speechGaze=false;clearTimeout(gazeTimer);rig?.setState({x:0,y:0,presentationTone:'neutral'});},
    present(el){if(!el)return false;const a=$('auraButton').getBoundingClientRect(),b=el.getBoundingClientRect();return rig?.requestMotion(b.left+b.width/2<a.left+a.width/2?'present-left':'present-right')===true;},
    listening(on) { state.listening = on; rig?.setState({ listening: on }); },
    // Turn toward an element on screen, hold, then look straight ahead again.
    lookAt(el, ms = 2400, priority=false) {
      if(speechGaze&&!priority)return;
      if(priority)speechGaze=true;
      const c = $('auraButton').getBoundingClientRect(), r = el.getBoundingClientRect();
      const x = Math.max(-1, Math.min(1, ((r.left + r.width / 2) - (c.left + c.width / 2)) / (innerWidth / 2)));
      // Seen whole, her eyes are near the top of the canvas, not in its middle.
      const eyes = gallery ? 0.25 : document.body.classList.contains('full-body') ? 0.12 : 0.5;
      const y = Math.max(-1, Math.min(1, ((r.top + r.height / 2) - (c.top + c.height * eyes)) / (innerHeight / 2)));
      rig?.setState({ x, y });
      clearTimeout(gazeTimer); gazeTimer = setTimeout(() => {speechGaze=false;rig?.setState({x:0,y:0});}, ms);
    },
  };
})();

// Room sound: a soft leather-chair creak when she shifts her weight (the rig reports the shift and its size).
// Synthesised as a stick-slip series of short resonant pulses, so no recording ships and no two creaks are the
// same. Only while spoken replies are on, and only once the browser allows audio after an operator gesture.
const foley = (() => {
  let ctx = null, lastAt = 0;
  return {
    chair(strength = 0.5) {
      if (detached || document.hidden || !voice?.on) return false;
      const now = performance.now(); if (now - lastAt < 2500) return false; lastAt = now;
      try { ctx ??= new AudioContext(); } catch { return false; }
      if (ctx.state === 'suspended') { void ctx.resume().catch(() => {}); return false; }
      const level = Math.min(1, Math.max(0.15, strength)), t0 = ctx.currentTime + 0.02;
      const out = ctx.createGain(); out.gain.value = 0.028 * level; out.connect(ctx.destination);
      const noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.03), ctx.sampleRate), data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (data.length * 0.25));
      const base = 150 + Math.random() * 220, pulses = 5 + Math.round(level * 9 + Math.random() * 4);
      let t = t0;
      for (let p = 0; p < pulses; p++) {
        const src = ctx.createBufferSource(); src.buffer = noise; src.playbackRate.value = 0.7 + Math.random() * 0.6;
        const band = ctx.createBiquadFilter(); band.type = 'bandpass'; band.Q.value = 6 + Math.random() * 6;
        band.frequency.value = base * (1 + p / pulses * (Math.random() < 0.5 ? 0.35 : -0.2));
        const env = ctx.createGain(); env.gain.setValueAtTime(0.6 + Math.random() * 0.4, t); env.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
        src.connect(band).connect(env).connect(out); src.start(t); src.stop(t + 0.07);
        t += 0.012 + Math.random() * 0.03;
      }
      setTimeout(() => out.disconnect(), (t - t0 + 0.2) * 1000);
      return true;
    },
  };
})();
document.addEventListener('aura-foley', e => { if (e.detail?.kind === 'chair') foley.chair(Number(e.detail.strength) || 0.5); });


// Presentation state is independent of task execution; only observed activity opens the work view.
let sceneMode = 'talk', lastConversationAt = Date.now(), lastWorkAt = 0, lastAnnouncementAt = 0;
let lastOperatorAt=Date.now(),presenceArmed=false,presenceStep=0,lastPresenceAt=0,pendingWorkAt=0,lastAutoWorkAt=0;
function operatorActivity(){lastOperatorAt=Date.now();presenceArmed=true;presenceStep=0;lastPresenceAt=0;markConversation();}
function presenceTick(){
  if(detached||document.hidden||!$('proactiveAura')?.checked||!presenceArmed||busy||chatTurnActive||voice.speaking||speechTurn?.active||$('input').value.trim())return;
  const now=Date.now(),quiet=now-Math.max(lastConversationAt,lastOperatorAt);
  if(pendingWorkAt&&now-pendingWorkAt<30000&&now-lastAutoWorkAt>60000&&quiet>7000){
    lastAutoWorkAt=now;pendingWorkAt=0;
    if(gallery){if(!gallery.isOpen('tools'))gallery.open('tools',{background:true});}
    else {showWork();expand('tools');}
    const panel=holo('tools')?.el;if(panel){aura.lookAt(panel,2400,true);aura.present(panel);}
    if(presenceStep===0&&now-lastPresenceAt>60000){presenceStep=1;presenceSay('Jag visar senaste arbetet i terminalen.');}
    return;
  }
  // No idle check-in questions: Aura speaks only when she has work to show.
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
const presentationText = desktopText('Opening the terminal so you can follow my work.','Jag visar nu terminalen. Där kan du enklare se vad jag gör.');
function setSceneMode(mode) {
  if (detached) return;
  if (sceneMode === mode && document.body.dataset.sceneMode === mode) return;
  sceneMode = mode; document.body.dataset.sceneMode = mode;
  if(gallery)return;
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
  if(gallery)return;
  for (const h of holos.values()) { const rail = PANELS[h.id]?.rail; if (h.id !== id && rail && h.el.parentElement !== $(rail)) $(rail).append(h.el); }
  for (const h of holos.values()) h.el.classList.toggle('work-primary', h.id === id);
  const selected = holo(id).el; selected.classList.add('work-primary');
  if (sceneMode !== 'talk' && selected.parentElement !== $('railRight')) $('railRight').append(selected);
}
function markConversation() {
  lastConversationAt = Date.now(); if(!workLayoutPinned)setSceneMode('talk');
}
function showWork({ announce = false } = {}) {
  if (gallery || document.body.classList.contains('split') || document.hidden) return;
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
  if (id.startsWith('term:') && !desktopReady) selectWorkTerminal(id);
  else if (!holos.has(presentedTerminal)) selectWorkTerminal('tools');
}
function updateScene() {
  if (gallery || document.hidden || document.body.classList.contains('split') || !workLayoutPinned) return;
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
  mission: { title: desktopText('Intelligence Connect','Intelligens Connect'), rail: 'railLeft', board: true },
  browser: { title: 'Browser', rail: 'railRight', view: true },
  tools: { title: 'Live activity', rail: 'railRight' },
};
const holos = new Map();
// Window visibility is a local presentation preference, never a mission action.
let boardWindow = 'open';
try { const saved = localStorage.getItem('jaco.stage.board-window'); if (['open','minimized','closed'].includes(saved)) boardWindow=saved; } catch {}
function setBoardWindow(state) {
  if (!['open','minimized','closed'].includes(state)) return;
  boardWindow=state;
  if(gallery){if(state==='open')gallery.open('mission');else gallery.visibility('mission',state);saveWorkspaceLayout();return;}
  try { localStorage.setItem('jaco.stage.board-window',state); } catch {}
  const h=holos.get('mission');
  if(h) {h.el.hidden=state!=='open';if(state!=='open')h.el.classList.remove('focus');}
  document.body.dataset.boardWindow=state;
  $('taskBoard').hidden=state==='closed';
  $('taskBoard').setAttribute('aria-pressed',String(state==='open'));
  $('taskBoard').title=state==='minimized'?desktopText('Restore Intelligence Connect','Återställ Intelligens Connect'):desktopText('Minimize Intelligence Connect','Minimera Intelligens Connect');
  if(state!=='open'&&expandedPanel==='mission')expand(null);
  syncWorkBudget();
  saveWorkspaceLayout();
}
function openBoardWindow() {
  setBoardWindow('open');
  workLayoutPinned=true;
  try { localStorage.setItem('jaco.stage.layout','work'); } catch {}
  setSceneMode('idle');
  boardKey=''; refreshBoard();saveWorkspaceLayout();
}

// Desktop state is separate from runtime state. A switch does not post to any mission or project API.
let desktopReady=false, desktopApplying=false, desktopState=null;
let observedPlans=[], preferredTerminal='tools';
function activeDesktop(){return desktopState?.items.find(w=>w.id===desktopState.activeId);}
function captureWorkspaceLayout(){return {
  board:boardWindow,work:workLayoutPinned,ide:gallery?gallery.isOpen('ide'):!$('idePane').hidden,
  split:parseInt(getComputedStyle(document.documentElement).getPropertyValue('--split'))||0,
  terminal:preferredTerminal,planId:activeDesktop()?.layout.planId??(activeDesktop()?.layout.planId===null?null:'@active')
};}
function persistDesktop(){try{localStorage.setItem(DESKTOP_WORKSPACES_KEY,JSON.stringify(desktopState));}catch{}}
function saveWorkspaceLayout(){if(!desktopReady||desktopApplying||!activeDesktop())return;desktopState=saveDesktopWorkspaceLayout(desktopState,desktopState.activeId,captureWorkspaceLayout());persistDesktop();}
function updateWorkspaceChoices(){
  if(!desktopReady)return;
  const active=activeDesktop(), selected=active.layout.planId;
  const planOptions=[new Option('No plan linked',''),new Option('Follow active plan (shared)','@active'),...observedPlans.map(p=>new Option(String(p.objective||p.identity).slice(0,110),p.identity))];
  if(selected&&selected!=='@active'&&!observedPlans.some(p=>p.identity===selected))planOptions.push(new Option('Saved plan unavailable',selected));
  const plan=$('workspacePlan');if(document.activeElement!==plan){plan.replaceChildren(...planOptions);plan.value=selected??'';}
  $('workspacePlanStatus').textContent=selected&&selected!=='@active'&&!observedPlans.some(p=>p.identity===selected)?'Waiting for saved plan':selected===null?'No plan selected':'';
  const terminal=$('workspaceTerminal'),ids=['tools',...holos.keys()].filter((id,i,all)=>(id==='tools'||id.startsWith('term:'))&&all.indexOf(id)===i);
  if(!ids.includes(preferredTerminal))ids.push(preferredTerminal);
  if(document.activeElement!==terminal){terminal.replaceChildren(...ids.map(id=>new Option(id==='tools'?'Live activity':id.slice(5)+(PANELS[id]?'':' (unavailable)'),id)));terminal.value=preferredTerminal;}
}
function renderDesktopWorkspaces(){
  const active=activeDesktop();if(!active)return;
  $('workspaceTitle').textContent=active.name;
  $('workspaceList').replaceChildren(...desktopState.items.map(w=>{
    const b=document.createElement('button');b.type='button';b.textContent=w.name;b.setAttribute('aria-pressed',String(w.id===active.id));b.addEventListener('click',()=>switchDesktopWorkspace(w.id));return b;
  }));updateWorkspaceChoices();
}
function applyDesktopWorkspace(){
  const w=activeDesktop();if(!w)return;desktopApplying=true;
  try{
    const l=w.layout;preferredTerminal=l.terminal;
    expand(null);unfocus();setBoardWindow(l.board);setIde(l.ide);workLayoutPinned=l.work;
    selectWorkTerminal(PANELS[preferredTerminal]?preferredTerminal:'tools');
    setSceneMode(workLayoutPinned?'idle':'talk');
    if(l.split>0)document.documentElement.style.setProperty('--split',Math.min(l.split,innerWidth)+'px');else document.documentElement.style.removeProperty('--split');
    lastPlan=null;missionActions=[];boardKey='';renderBoard(null,[]);
    renderDesktopWorkspaces();gallery?.refreshSharedWorkspaces?.();void refreshBoard();
  }finally{desktopApplying=false;}
  persistDesktop();
}
function switchDesktopWorkspace(id){
  if(!desktopReady||!desktopState.items.some(w=>w.id===id)||id===desktopState.activeId)return;
  saveWorkspaceLayout();desktopState={...desktopState,activeId:id};applyDesktopWorkspace();if(gallery)gallery.visibility('workspaces','closed');
}
function chooseWorkspaceTerminal(id){
  if(!PANELS[id])return;
  preferredTerminal=id;selectWorkTerminal(id);if(gallery)gallery.open(id);saveWorkspaceLayout();updateWorkspaceChoices();
}
function initDesktopWorkspaces(){
  let raw=null;try{raw=JSON.parse(localStorage.getItem(DESKTOP_WORKSPACES_KEY)||'null');}catch{}
  desktopState=normalizeDesktopWorkspaces(raw,captureWorkspaceLayout());desktopReady=true;
  $('workspaceCreate').addEventListener('submit',e=>{
    e.preventDefault();saveWorkspaceLayout();const next=createDesktopWorkspace(desktopState,crypto.randomUUID(),$('workspaceName').value);
    if(next===desktopState){$('workspaceName').setCustomValidity('Choose a unique workspace name (maximum 40).');$('workspaceName').reportValidity();return;}
    desktopState=next;$('workspaceName').value='';applyDesktopWorkspace();if(gallery)gallery.visibility('workspaces','closed');
  });
  $('workspaceName').addEventListener('input',()=> $('workspaceName').setCustomValidity(''));
  $('workspacePlan').addEventListener('change',()=>{
    const w=activeDesktop();desktopState=saveDesktopWorkspaceLayout(desktopState,w.id,{...captureWorkspaceLayout(),planId:$('workspacePlan').value||null});
    persistDesktop();lastPlan=null;missionActions=[];boardKey='';renderBoard(null,[]);updateWorkspaceChoices();gallery?.refreshSharedWorkspaces?.();void refreshBoard();
  });
  $('workspaceTerminal').addEventListener('change',()=>chooseWorkspaceTerminal($('workspaceTerminal').value));
  addEventListener('pagehide',saveWorkspaceLayout);
  preferredTerminal=activeDesktop().layout.terminal;
  renderDesktopWorkspaces();
}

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
    + `<div class="holo-body">${spec.board ? '<div class="gameboard-workbench"><div class="board-host"></div><div class="gameboard-live" aria-label="Live task manager and terminal"></div></div>' : ''}<ol></ol><div class="none">Nothing yet</div></div>`;
  el.querySelector('.grow').textContent = spec.title;
  if(spec.board)el.querySelector('.grow').prepend(gameboardMark(24));
  // Every panel can be made large (operator 2026-11-30); the same button or Escape makes it small again.
  const grow = document.createElement('button'); grow.type = 'button'; grow.dataset.a = 'expand'; grow.className = 'expand';
  grow.title = 'Enlarge'; grow.setAttribute('aria-label', 'Enlarge ' + spec.title); grow.textContent = '⤢';
  el.querySelector('.holo-head').append(grow);
  if (id==='mission') {
    for(const [action,label,title] of [['minimize','\u2212',desktopText('Minimize Intelligence Connect','Minimera Intelligens Connect')],['close','\u00d7',desktopText('Close Intelligence Connect','Stäng Intelligens Connect')]]){
      const button=document.createElement('button');button.type='button';button.dataset.a=action;
      button.className='desktop-window-control';button.textContent=label;button.title=title;button.setAttribute('aria-label',title);
      el.querySelector('.holo-head').append(button);
    }
    el.hidden=boardWindow!=='open';
  }
  $(spec.rail).appendChild(el);
  const h = { id, el, list: el.querySelector('ol'), none: el.querySelector('.none'), liveTimer: 0 };
  el.addEventListener('click', e => {
    if (e.target.closest('.term-controls')) return;
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'minimize') return setBoardWindow('minimized');
    if (a === 'close') return setBoardWindow('closed');
    if (a === 'enlarge') return openViewer();
    if (a === 'expand') return expand(el.classList.contains('expanded') ? null : id);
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
  if (look && !h.el.hidden && (!gallery||gallery.isOpen(id))) aura.lookAt(h.el);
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
  ids = ids.map(id => id === 'terminal' ? (holos.has(presentedTerminal) ? presentedTerminal : 'tools') : id);
  if(gallery){if(by==='operator')for(const id of ids.filter(id=>PANELS[id]))gallery.open(id);return;}
  const wanted = new Set(ids.filter(id => PANELS[id] && (id!=='mission'||boardWindow==='open')).slice(0, 2));
  if (!wanted.size) return;
  for (const h of holos.values()) h.el.classList.toggle('focus', wanted.has(h.id));
  for (const id of wanted) holo(id).el.classList.add('focus');
  aura.lookAt(holo([...wanted][0]).el, 3000, speech||by==='operator');
  if (wanted.has('browser')) refreshBrowserView();
  if (wanted.has('mission')) { boardKey = ''; refreshBoard(); } // replay the strategy line when it is shown
  // What she describes opens large beside her, so the operator can read along.
  if (by === 'aura') expand([...wanted][0]);
  clearTimeout(focusTimer);
  if (by === 'aura') focusTimer = setTimeout(() => unfocus(), 45000);
  syncWorkBudget();
}
function unfocus(id) { for (const h of holos.values()) if (!id || h.id === id) h.el.classList.remove('focus'); if (!id || expandedPanel === id) expand(null); syncWorkBudget(); }
// One panel at a time is large; null makes it small again.
let expandedPanel = null;
function expand(id) {
  if(gallery){if(id)gallery.open(id);return;}
  expandedPanel = id && PANELS[id] && (id!=='mission'||boardWindow==='open') ? id : null;
  for (const h of holos.values()) {
    const on = h.id === expandedPanel;
    h.el.classList.toggle('expanded', on);
    const button = h.el.querySelector('button.expand');
    if (button) { button.textContent = on ? '⤡' : '⤢'; button.title = on ? 'Make smaller' : 'Enlarge'; }
  }
  document.body.classList.toggle('panel-expanded', Boolean(expandedPanel));
  if (expandedPanel === 'mission') { boardKey = ''; refreshBoard(); }
  if (expandedPanel === 'browser') refreshBrowserView();
  syncWorkBudget();
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && expandedPanel) expand(null); });
// When work stops she says so, and a notice stays until it is read (operator 2026-11-30).
let lastStopAt = 0;
function announceStop(text) {
  const line = readableEvent(text, 220);
  $('stageAlertText').textContent = 'Stopped: ' + line;
  $('stageAlert').hidden = false;
  $('auraLine').textContent = 'Something stopped';
  if(!gallery)expand(holos.has(presentedTerminal) ? presentedTerminal : 'tools');
  else addLine('tools','Stopped: '+line,'fail',{quiet:true});
  if(expandedPanel&&holos.has(expandedPanel))aura.lookAt(holo(expandedPanel).el, 3000, true);
  if (Date.now() - lastStopAt > 20000 && voice.on && !chatTurnActive && !busy && !voice.speaking) {
    const spoken = 'Something stopped. ' + line;
    void voice.speak({ text: spoken, parts: [{ text: spoken, cues: [] }] });
  }
  lastStopAt = Date.now();
}
if (!detached) {
  $('stageAlertClose').addEventListener('click', () => { $('stageAlert').hidden = true; });
  // The live activity terminal is always on the stage (after the rest of the page has been set up).
  setTimeout(() => holo('tools'), 0);
}
const MENTIONS = {
  mission: /(pågår|pågående|uppdrag|mission|planen|strategi|nästa steg|arbetar med|jobbar med|current work|in progress)/i,
  browser: /(webbläsar|browser|wikipedia|google|webbsida|webbplats|fliken|the page)/i,
  tools: /(verktyg|terminal|kommando|tool call|verktygsanrop)/i,
};
function mentioned(text) { return Object.entries(MENTIONS).filter(([, re]) => re.test(text)).map(([id]) => id); }

// ---------- Strategy board: only the steps, and a blue line into the step being worked on ----------
let boardKey = '', lastPlan = null, missionActions = [];
const boardLive = {board:null, tasks:null, terminals:null, calls:null, errors:{}, stamps:{}};
let taskRequest=null;
async function getLiveTaskData(){
  if(taskRequest)return taskRequest;
  if(boardLive.tasks&&!boardLive.errors.tasks&&Date.now()-(boardLive.stamps.tasks||0)<5000)return boardLive.tasks;
  taskRequest=(async()=>{
    try{
      const response=await fetch('/api/aura/workbench/agent-board',{cache:'no-store',signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw Error('HTTP '+response.status);
      const data=await response.json();
      if(data.success!==true||data.sources?.missions?.available!==true)throw Error('Mission ledger unavailable');
      boardLive.tasks=data;boardLive.stamps.tasks=Date.now();delete boardLive.errors.tasks;
      renderLiveWorkbench();return data;
    }catch(error){boardLive.errors.tasks=String(error.message||error);renderLiveWorkbench();throw error;}
    finally{taskRequest=null;}
  })();
  return taskRequest;
}
function setBoardLive(source,value){
  boardLive[source]=value;boardLive.stamps[source]=Date.now();delete boardLive.errors[source];
  renderLiveWorkbench();
}
function renderLiveWorkbench(){
  const h=holos.get('mission'),host=h?.el.querySelector('.gameboard-live');
  if(!host||document.hidden||h.el.hidden||boardWindow!=='open')return;
  const p=liveGameboardProjection(boardLive.board,lastPlan,boardLive.tasks,boardLive.terminals,boardLive.calls);
  const key=JSON.stringify([p,boardLive.errors]);
  if(host.dataset.snapshot===key)return;
  host.dataset.snapshot=key;
  const scroll=host.scrollTop;
  const el=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n;};
  const section=(name,description)=>{const s=el('section','gb-live-section');s.append(el('h3','gb-live-heading',name));if(description)s.append(el('p','gb-live-muted',description));return s;};
  const status=(source)=>boardLive.errors[source]?'STALE / unavailable: '+boardLive.errors[source]:boardLive[source]?'Observed '+new Date(boardLive.stamps[source]).toLocaleTimeString():'Waiting for runtime';
  const task=section('02 / Task manager','Mission ledger | '+status('tasks')+' | Blueprint '+status('board'));
  const counts=el('div','gb-live-counts');
  if(p.counts){for(const [state,n] of Object.entries(p.counts)){if(!Number.isSafeInteger(n)||n<0)continue;const tile=el('div','gb-live-count');tile.dataset.state=state;tile.append(el('strong','',n),el('small','',state));counts.append(tile);}}
  else counts.append(el('span','gb-live-muted','Global task counts unavailable.'));
  task.append(counts);
  if(p.truncated)task.append(el('p','gb-live-muted','Runtime history is limited; missing records are not proof of no work.'));
  task.append(el('h4','gb-live-subheading','Blueprint-linked missions'));
  if(!p.linked.length)task.append(el('p','gb-live-empty',p.graphId?'No explicit mission binding observed for this blueprint.':'No blueprint selected.'));
  for(const m of p.linked){
    const card=el('article','gb-live-card');card.dataset.state=m.status;
    card.append(el('strong','',m.status+(m.phase?' / '+m.phase:'')),el('div','gb-live-goal',m.goal||m.id),
      el('small','gb-live-muted',(m.nodeKey?'Step '+m.nodeKey+' | ':'')+m.id));
    if(m.verified!==null||m.failed!==null){
      const metric=el('div','gb-live-metrics');
      metric.append(el('span','gb-good',m.verified===null?'Verified unknown':m.verified+' verified'),el('span','gb-bad',m.failed===null?'Failed unknown':m.failed+' failed'));
      card.append(metric);
      if(m.verified!==null&&m.failed!==null&&m.verified+m.failed>0){
        const bar=el('div','gb-live-bar');bar.setAttribute('role','img');bar.setAttribute('aria-label',m.verified+' verified, '+m.failed+' failed actions');
        const good=el('span','gb-good-bar'),bad=el('span','gb-bad-bar');good.style.flex=String(m.verified);bad.style.flex=String(m.failed);bar.append(good,bad);card.append(bar);
      }
    }
    if(m.remaining!==null)card.append(el('small','gb-live-muted',m.remaining+' reported remaining actions; not goal percentage.'));
    if(m.strategy?.recommendedMove)card.append(el('div','gb-live-strategy','Aura strategy: '+m.strategy.recommendedMove+' (recommendation)'));
    if(m.blocker)card.append(el('div','gb-bad',m.blocker));
    if(m.replan?.reason)card.append(el('div','gb-live-strategy','Requested replan: '+m.replan.reason));
    for(const r of m.receipts.slice(-3)){const state=r.outcomeUnknown?'UNKNOWN':r.ok===true&&r.verified===true?'VERIFIED':r.ok===false?'FAILED':'OBSERVED';card.append(el('div','gb-live-receipt',state+' | '+String(r.type||'action')+' | '+String(r.actionId||'no action ID')));}
    task.append(card);
  }
  if(p.conflicts.length)task.append(el('p','gb-bad','Conflicting identity bindings omitted: '+p.conflicts.length));
  if(p.replans.length){const history=el('details','gb-live-replans');history.append(el('summary','','Blueprint revisions ('+p.replans.length+')'));for(const r of p.replans)history.append(el('p','gb-live-muted',r.reason||'Replan recorded'));task.append(history);}
  const terminal=section('03 / Live terminal','Runtime receipts | '+status('terminals')+' | MCP '+status('calls'));
  terminal.append(el('h4','gb-live-subheading','Blueprint execution evidence'));
  if(!p.exactEvents.length&&!p.terminalLinked.length&&!p.callLinked.length)terminal.append(el('p','gb-live-empty','No linked action receipts in the current window.'));
  for(const e of p.exactEvents.slice(0,8)){const row=el('div','gb-live-receipt',String(e.outcome)+' | '+String(e.taskType||e.type)+' | '+String(e.evidenceRef||e.id));row.dataset.state=e.outcome;terminal.append(row);}
  for(const c of p.callLinked.slice(-4))terminal.append(el('div','gb-live-receipt',String(c.server||'mcp')+'.'+String(c.tool)+' | '+String(c.outcome)));
  for(const e of p.terminalLinked.slice(-4))terminal.append(el('pre','gb-live-output','$ '+String(e.command||'')+'\n'+String(e.output||'').slice(-1000)));
  const global=el('details','gb-live-global');global.open=true;
  global.append(el('summary','','Global runtime activity (not linked to blueprint)'));
  global.append(el('p','gb-live-muted','Unattributed terminal/MCP records never advance a plan.'));
  for(const e of p.terminalGlobal.slice(-3)){
    const card=el('article','gb-live-card');card.append(el('small','gb-live-muted',String(e.terminal)+' | '+(e.ok===true?'COMPLETED':e.ok===false?'FAILED':'UNKNOWN')+' | '+String(e.at||'')),el('pre','gb-live-output','$ '+String(e.command||'')+'\n'+String(e.output||'').slice(-1200)));global.append(card);
  }
  for(const c of p.callGlobal.slice(-6))global.append(el('div','gb-live-receipt',String(c.server||'mcp')+'.'+String(c.tool)+' | '+String(c.outcome||'UNKNOWN')+(c.ms!=null?' | '+c.ms+' ms':'')));
  if(!p.terminalGlobal.length&&!p.callGlobal.length)global.append(el('p','gb-live-empty','No global receipts returned.'));
  terminal.append(global);
  host.replaceChildren(task,terminal);host.scrollTop=scroll;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function renderBoard(plan, subs) {
  const h = holo('mission'), host = h.el.querySelector('.board-host');
  if (!plan) { host.replaceChildren(); boardKey = ''; h.none.hidden = false; h.none.textContent='No goal observed'; renderLiveWorkbench(); return; }
  const nodes = Array.isArray(plan.nodes) ? plan.nodes : [];
  const ageMinutes = Number.isSafeInteger(plan.pickup?.ageSeconds) ? Math.floor(plan.pickup.ageSeconds / 60) : null;
  const key = JSON.stringify([plan.identity, plan.objective, plan.status, plan.pickup?.cause, plan.pickup?.next, plan.pickup?.stale, ageMinutes, nodes.map(n => [n.identity, n.title, n.status,n.blocker,n.dependencies,n.evidenceRefs]), subs]);
  if (key === boardKey) return;
  boardKey = key;
  const { verified, total } = verifiedPlanProgress(nodes);
  const node = (tag, cls, value) => {
    const el = document.createElement(tag); el.className = cls;
    if (value !== undefined) el.textContent = String(value);
    return el;
  };
  const blueprint = node('h3','gb-live-heading','01 / Blueprint');
  const pickup = {
    MOVE_RESERVED: 'Executor has reserved a step (not yet verified)',
    QUEUED_FOR_EXECUTOR: 'Waiting for an executor',
    WAITING_OPERATOR_APPROVAL: 'Waiting for your decision',
    NO_MISSION_GRAPH_YET: 'Goal received; no plan yet',
    NO_READY_MOVE: 'No ready step; check blockers',
    WAITING_MODEL: 'Reserved step: waiting for the selected model',
    WAITING_PLANNING_RECOVERY: 'Reserved step: waiting for planning recovery',
    WAITING_EXECUTOR: 'Step reserved; waiting for executor to act',
    WAITING_EXECUTOR_OPERATOR: 'Reserved step: waiting for your decision',
    EXECUTOR_BLOCKED: 'Reserved step: execution blocked',
  }[plan.pickup?.cause];
  const timing = pickup && ageMinutes !== null ? ' | '+(ageMinutes === 0 ? '<1 min' : ageMinutes+' min') : '';
  const source = node('p','gb-live-muted','Aura Strategy Runtime | '+(pickup || plan.status)+timing+' | '+plan.identity);
  const objective = node('div', 'board-objective', plan.objective || 'Current mission');
  const summary = node('div', 'board-summary', verified + ' / ' + total + ' verified');
  const progress = document.createElement('progress'); progress.className = 'board-progress';
  progress.max = Math.max(1, total); progress.hidden = total === 0; progress.value = verified; progress.setAttribute('aria-label', 'Verified mission steps');
  const list = node('div', 'board-steps'); list.setAttribute('role', 'list');
  const seenRunning = nodes.findIndex(n => n.status === 'RUNNING');
  nodes.forEach((n, i) => {
    const status = String(n.status || 'PENDING').toUpperCase();
    const row = node('div', 'board-step'); row.dataset.state = status; row.setAttribute('role', 'listitem');
    if (status === 'RUNNING') row.setAttribute('aria-current', 'step');
    row.append(node('span', 'board-marker', ''), node('span', 'board-step-title', n.title || n.identity || 'Step ' + (i + 1)), node('span', 'board-state', status === 'RUNNING' && plan.pickup?.cause === 'MOVE_RESERVED' ? 'reserved' : status.toLowerCase().replace(/_/g, ' ')));
    list.append(row);
    const deps=Array.isArray(n.dependencies)?n.dependencies:[];
    const refs=Array.isArray(n.evidenceRefs)?n.evidenceRefs:[];
    if(deps.length||refs.length||n.blocker){const meta=node('div','gb-node-meta');if(n.blocker)meta.append(node('span','','Blocker: '+n.blocker));if(deps.length)meta.append(node('span','','Requires: '+deps.map(k=>nodes.find(x=>x.identity===k)?.title||k).join(' / ')));if(refs.length)meta.append(node('span','','Evidence: '+refs.join(', ')));list.append(meta);}
    if (i === seenRunning && subs.length) {
      const details = node('div', 'board-actions');
      for (const s of subs) details.append(node('div', 'board-action', s));
      list.append(details);
    }
  });
  const previousScroll = host.scrollTop;
  host.replaceChildren(blueprint, source, objective, summary, progress, list);
  host.scrollTop = previousScroll;
  h.none.hidden = true;
}

let boardBusy = false;
async function refreshBoard() {
  // A hidden page is not looked at, and a slow answer must not stack up behind itself.
  if (boardBusy || document.hidden) return;
  boardBusy = true;
  try {
    const response=await fetch('/api/aura/workbench/gameboard',{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error('HTTP '+response.status);
    const g=await response.json();
    if(g.success!==true)throw Error(g.error||'Gameboard unavailable');
    observedPlans=Array.isArray(g.plans)?g.plans.filter(p=>p&&typeof p.identity==='string'):[];
    const plan = chooseDesktopPlan(observedPlans,desktopReady?activeDesktop().layout.planId:'@active');
    updateWorkspaceChoices();
    // Sub-steps: the actions Nova actually ran for the current mission of this plan (observed, newest last).
    const mission = (g.missions || []).find(m => m.graphId === plan?.identity && /RUNNING|ACTIVE|PLANNING/.test(m.status)) || (g.missions || []).find(m => m.graphId === plan?.identity);
    const subs = (g.activity || []).filter(a => a.missionId === mission?.identity && a.taskType).slice(0, 5).reverse().map(a => `${a.taskType} ${a.outcome === 'VERIFIED' ? 'verified' : String(a.outcome || '').toLowerCase()}`);
    const changed = lastPlan && JSON.stringify(lastPlan.nodes?.map(n => n.status)) !== JSON.stringify(plan?.nodes?.map(n => n.status));
    lastPlan = plan; missionActions = subs;
    renderBoard(plan, subs);
    setBoardLive('board',g);
    if(boardWindow==='open')void getLiveTaskData().catch(()=>{});
    if (changed) activate('mission');
  } catch (error) { boardLive.errors.board=String(error.message||error);renderLiveWorkbench();const h=holos.get('mission');if(h){h.none.hidden=false;h.none.textContent='Blueprint connection unavailable; previous view may be stale.';} } finally { boardBusy = false; }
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
let restoringHistory;
function loadHistory(){
  return restoringHistory ??= restoreConversation();
}
async function restoreConversation() {
  try {
    const response = await fetch('/api/aura/chat/session', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    const data = await response.json();
    if(!response.ok || !Array.isArray(data.messages))throw Error('CHAT_HISTORY_UNAVAILABLE');
    for (const m of (data.messages || []).filter(m => m.role === 'user' || m.role === 'assistant').slice(-12)) {
      history.push({ role: m.role, content: m.content });
      message(m.role, m.role === 'assistant' ? workspaceReplyText(m.content) : m.content);
    }
    log.scrollTop = log.scrollHeight;
  } catch {
    // A cold runtime can still be opening the encrypted store. Retry on the
    // first send, never replay older history over a conversation already in progress.
    if(!busy && !history.length)restoringHistory=undefined;
    message('system', desktopText('Chat history could not be read. You can still talk to Aura.', 'Chatthistoriken kunde inte läsas. Du kan fortfarande prata med Aura.'));
  }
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
    disconnect();if(current===handle)aura.voice(null);return heard;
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
      audio.onpause=()=>{if(current===handle)aura.voice(null);};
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
      const from = engine==='gemini'&&!parts.some(p=>p.cues?.length)?await speakStreamed(parts.map(p=>p.text),lang,handle,controller):0;
      if(current!==handle||from>=parts.length)return;
      let next = synth(parts[from].text);
      for (let i = from; i < parts.length; i++) {
        const part = await next; if (current !== handle) return;
        index=i;aura.expression('neutral');
        if (i + 1 < parts.length) { next = synth(parts[i + 1].text); next.catch(() => {}); }
        await play(part); if (current !== handle) return;
      }
    } catch (error) { if (!controller.signal.aborted) {revealText();note(desktopText('Voice playback failed. The text is still available.','Rösten kunde inte spelas upp. Textsvaret finns kvar.'));} }
    finally { if (current === handle) {gate.cancel();rememberPlayback(handle);current=null;clear();handle.onCancel.forEach(f=>f());aura.voice(null);aura.clearPresentation();urls.forEach(u => URL.revokeObjectURL(u));} listen();queueMicrotask(drainChatQueue); }
  }
  $('voice').addEventListener('change', () => {readAloud=$('voice').checked;store('jaco.stage.voice',readAloud);show();if(!readAloud){if(!$('textReplies').checked){$('textReplies').checked=true;showText();}stop();listen();queueMicrotask(drainChatQueue);}});
  return { speak, stop, get on() { return readAloud; }, set on(v) { readAloud = v; store('jaco.stage.voice', v); show(); }, get speaking() { return Boolean(current); }, get playbackText() { return current?.text || (Date.now()<recentUntil?recentPlayback:""); } };
})();

// Conversation: listen, send after a short pause, hear her answer, listen again. Browser speech recognition;
// in Chrome it is Google's service, so the words leave this computer (the same note the IDE portrait gives).
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let talking = false, recognition = null, speechTurn = null, quickEnds = 0, busy = false;
let recognitionWatchdog=null, recognitionRetry=null, recognitionGeneration=0, networkFailures=0;
function speechStatus(status, detail=''){const b=$('talk');b.dataset.speechState=status;b.title=detail||status;b.classList.toggle('listening',status==='listening'||status==='hearing');aura.listening(status==='listening'||status==='hearing');if(detail)note(detail);}
function retryListen(ms=350){clearTimeout(recognitionRetry);const generation=recognitionGeneration;recognitionRetry=setTimeout(()=>{if(generation===recognitionGeneration)listen();},ms);}
let queuedSpeech = [], chatTurnActive = false;
if (!Recognition) { $('talk').disabled = true; $('talk').title = 'This browser has no speech recognition'; }
function stopListening({preserveTurn=false}={}) {
  const r = recognition; recognition = null;
  clearTimeout(recognitionWatchdog);recognitionWatchdog=null;
  if(!preserveTurn){speechTurn?.cancel();speechTurn=null;}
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
  r.lang = document.documentElement.lang==='sv'?'sv-SE':'en-US'; r.continuous = true; r.interimResults = true;
  speechStatus('starting','Startar taligenkanning...');
  recognitionWatchdog=setTimeout(()=>{if(recognition===r){stopListening();if(++quickEnds>=3){speechStatus('error','Taligenkanningen startade inte. Kontrollera mikrofon och webblasare.');void setTalking(false);}else retryListen(800);}},8000);
  r.onstart=()=>{if(recognition!==r)return;speechStatus('starting','Taligenkanning ansluten. Vantar pa mikrofonen.');};
  r.onaudiostart=()=>{if(recognition!==r)return;clearTimeout(recognitionWatchdog);speechStatus('listening','Lyssnar. Tala med Aura.');};
  const startedAt = Date.now();
  const turn = speechTurn ??= createConversationSpeech({
    onStart:()=>{markConversation();},
    onPlaybackInterrupt:()=>{voice.stop();},
    onText:text=>{if(text)note('Hort: '+text);},
    onSubmit:text=>{
      if(!talking)return;
      stopListening();
      submitSpoken(text);
      if(talking)retryListen(200);
    }
  });
  let finalIndex=0;
  r.onspeechstart=()=>{if(recognition===r){turn.speechStart();speechStatus('hearing','Tal upptackt.');}};
  r.onspeechend=()=>{if(recognition===r){turn.speechEnd();speechStatus('processing','Tolkar tal...');}};
  r.onresult=e=>{
    if(recognition!==r)return;
    const results=Array.from(e.results||[]);
    // The Web Speech API returns cumulative results in continuous mode.
    // Append each final segment once and never send a partial result.
    let interim=[];
    for(let i=finalIndex;i<results.length;i++){
      const result=results[i],text=String(result[0]?.transcript||'').trim();
      if(result.isFinal){finalIndex=i+1;if(turn.result(text,{final:true,playback:voice.playbackText,playbackActive:voice.speaking})){networkFailures=0;quickEnds=0;}}
      else if(text)interim.push(text);
    }
    if(interim.length)turn.result(interim.join(' '),{final:false,playback:voice.playbackText});
    if(turn.active)speechStatus('hearing');
  };
  r.onerror = e => {
    if(recognition!==r)return;
    const error=e.error;
    if(error==='no-speech'||error==='aborted')return; // onend performs the restart
    turn.sessionEnded();stopListening({preserveTurn:true});
    if(error==='network'&&++networkFailures<3){speechStatus('retry','Talservern tappade anslutningen. Forsoker igen.');retryListen(1000*networkFailures);return;}
    speechStatus('error',error==='not-allowed'||error==='service-not-allowed'?'Taligenkanning nekades. Kontrollera mikrofonbehorigheten och webblasarens taltjanst.': 'Taligenkanning misslyckades ('+error+').');
    void setTalking(false);
  };
  r.onend=()=>{
    if(recognition!==r)return;
    turn.sessionEnded();
    stopListening({preserveTurn:true});
    quickEnds = Date.now() - startedAt < 800 ? quickEnds + 1 : 0;
    if (quickEnds >= 3) { note('Listening stopped: the microphone did not stay open.'); setTalking(false); return; }
    retryListen(350);
  };
  try { r.start(); }
  catch(error) {stopListening();if(++quickEnds>=3){speechStatus('error','Kunde inte starta taligenkanning: '+(error?.name||error));void setTalking(false);}else retryListen(700);}
}
// Request microphone access on the first explicit Talk action.
async function askMicrophone() {
  if (!Recognition || !navigator.mediaDevices?.getUserMedia) return false;
  try { if ((await navigator.permissions?.query({ name: 'microphone' }))?.state === 'granted') return true; } catch { /* no permissions API */ }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: {echoCancellation:true,noiseSuppression:true,autoGainControl:true} });
    stream.getTracks().forEach(t => t.stop());
    note('Mikrofonen ar tillganglig. Startar taligenkanning.');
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
  recognitionGeneration++;clearTimeout(recognitionRetry);
  talking = on; $('talk').checked=on; $('talk').setAttribute('aria-pressed', String(on));
  // Microphone input is independent of spoken output. Closing input must not cancel a reply.
  if (!on) { stopListening(); if($('talk').dataset.speechState!=='error')speechStatus('off'); return; }
  const generation=recognitionGeneration;
  const allowed=await askMicrophone();
  if(generation!==recognitionGeneration||!talking)return;
  if (!allowed) { talking = false; $('talk').checked=false; $('talk').setAttribute('aria-pressed', 'false'); return; }
  if(!talking)return;
  note('Startar taligenkanning via webblasarens taltjanst.'); quickEnds = 0; networkFailures=0; listen();
}
$('talk').addEventListener('click', () => setTalking(!talking));
document.addEventListener('visibilitychange', () => { if (!detached) { if (document.hidden) { stopListening(); } else listen(); } });


// Reuse the current conversation and its single recognition owner.
function installAuraCall(){
  const panel=$('auraCall'), mic=$('talk'), status=$('callState'), end=$('hangUp');
  if(!panel || detached)return;
  let previous, wasCompact, home;
  const viewport=$('callViewport');
  function refresh(){
    if(!panel.open)return;
    const state=mic.dataset.speechState;
    status.textContent=!Recognition?desktopText('Speech recognition unavailable in this browser','Taligenkänning saknas i webbläsaren'):
      !talking?(state==='error'?mic.title:desktopText('Microphone off. Check permissions.','Mikrofonen är av. Kontrollera behörigheten.')):
      ({listening:desktopText('Listening','Lyssnar'),hearing:desktopText('Hearing you','Hör dig'),processing:desktopText('Processing','Bearbetar'),retry:desktopText('Reconnecting','Återansluter'),error:mic.title}[state]||desktopText('Connecting…','Ansluter…'));
    end.textContent=talking?desktopText('Hang up','Lägg på'):desktopText('Close','Stäng');
    const buttonState=!Recognition||state==='error'?'error':talking?'listening':'connecting';
    $('auraButton')?.setState?.(buttonState,buttonState==='error'?status.textContent:'');
    $('callAura')?.setState?.(buttonState,buttonState==='error'?status.textContent:'');
  }
  new MutationObserver(refresh).observe(mic,{attributes:true,attributeFilter:['data-speech-state','aria-pressed']});
  const openCall=async()=>{
    if(panel.open)return;
    panel.showModal();
    previous=voice.on;
    wasCompact=aura.isCompact();
    const button=$('auraButton');button.setState('connecting');$('callAura')?.setState?.('connecting');
    home=button.parentNode;
    viewport.append(button);
    aura.setCompact(false);
    dispatchEvent(new Event('resize'));
    if(Recognition){
      voice.on=true;
      if(!talking){const ready=setTalking(true);refresh();await ready;}
    }
    refresh();
  };
  $('callAura').addEventListener('aura-press',openCall);
  $('auraButton').addEventListener('aura-press',openCall);
  function hangUp(){
    if(!panel.open)return;
    if(Recognition){
      void setTalking(false);
      voice.stop();
      voice.on=previous;
    }
    panel.close();
    home.prepend($('auraButton'));$('auraButton')?.setState?.('idle');$('callAura')?.setState?.('idle');
    aura.setCompact(wasCompact);
    dispatchEvent(new Event('resize'));
  }
  end.addEventListener('click',hangUp);
  panel.addEventListener('cancel',event=>{event.preventDefault();hangUp();});
}
installAuraCall();

function applyDesktopWindowCommand(command,source='operator'){
  const receipt=gallery?.dispatch(command)||{verified:false,error:'DESKTOP_NOT_AVAILABLE'};
  addLine('tools','Desktop '+String(command?.action||'?')+' '+String(command?.app||'?')+': '+(receipt.verified?'window state verified':receipt.error||'not verified')+' ('+source+')',receipt.verified?'ok':'fail',{quiet:true,max:30});
  return receipt;
}
function drainChatQueue(){if(!chatTurnActive&&!voice.speaking&&queuedSpeech.length)void send(queuedSpeech.shift());}
async function send(text){
  operatorActivity();
  if(chatTurnActive||voice.speaking){queuedSpeech.push(text);note('Meddelandet ligger i kö.');return;}
  chatTurnActive=true;
  try{await runChatTurn(text);}finally{chatTurnActive=false;drainChatQueue();listen();}
}
async function runChatTurn(text) {
  // Presentation commands do not consume a model turn, or touch a mission.
  if(/^\/desktop(?:\s|$)/i.test(text.trim())){
    const command=parseDesktopCommand(text);
    if(!command){message('system','Invalid desktop command. Use /desktop open files.');return;}
    const receipt=applyDesktopWindowCommand(command);
    message('system',receipt.verified?'Desktop: '+command.app+' '+receipt.state:('Desktop request failed: '+(receipt.error||'not verified')));
    return;
  }
  markConversation();
  if (/^(?:aura[,:]?\s+)?(?:visa|öppna|show|open)\s+(?:gameboard|gameboarden|gameboardet)[.!]?\s*$/iu.test(text.trim())) {
    openBoardWindow();listen();return;
  }
  const ideIntent = stageIdeIntent(text);
  if (ideIntent) setIde(true);
  if (ideIntent === 'open') { listen(); return; }
  busy = true; $('send').disabled = false; aura.hold(true); unfocus(); listen();
  await loadHistory();
  const id = crypto.randomUUID(), started = performance.now();
  message('user', text);
  // Asking what is going on brings the strategy forward while Aura answers.
  if (MENTIONS.mission.test(text) || /vad (händer|gör du)|what are you doing|what's happening/i.test(text)) focus(['mission']);
  const thinking = message('assistant', desktopText('Looking into it…','Jag tittar på det…')); thinking.classList.add('thinking');
  $('auraLine').textContent = desktopText('Looking into it…','Jag tittar på det…');
  let answer='',plan=null;
  const perform=cue=>{
    if(cue.type==='focus'){if(gallery&&cue.explicitWindow===true)gallery.open(cue.value==='terminal'?presentedTerminal:cue.value,{background:true});else if(cue.value==='mission'&&cue.explicitBoard===true)openBoardWindow();focus([cue.value],{speech:true});if(!plan?.parts.some(p=>p.cues.some(c=>c.type==='motion')))aura.present(holos.get(cue.value)?.el);}
    else if(cue.type==='motion')aura.motion(cue.value);
    else if(cue.type==='expression')aura.expression(cue.value);
  };
  try {
    await api('/api/aura/chat/session/messages', { id, role: 'user', content: text });
    const data = await api('/api/aura/chat', {
            // Always the operator's configured policy (action mode); no read-only manual mode on the stage (operator 2026-11-30).
      message: text, interactionMode: 'action',
      connectedSession: { id, source: 'Aura Operator Stage' },
      messagesHistory: [...history.slice(-12), { role: 'user', content: text }], ragContext: [{source:'jaco://desktop-control',content:{instruction:DESKTOP_CONTROL_INSTRUCTION,apps:desktopAppCatalog().map(({id,command,windowCall,calls})=>({id,command,windowCall,calls}))}}],
    }, 370000);
    history.push({ role: 'user', content: text });
    const raw = String(data.reply || data.text || '').trim();
    if (!raw) throw new Error('The model returned an empty response.');
    const protocolLeak=/(?:^|[.!\n]\s*)TOOL_CALLS?\s+[\[{]/m.test(raw);
    if(protocolLeak)addLine('tools','Tool protocol returned as text; execution not verified.','fail');
    if(!protocolLeak&&!data.degraded&&!data.replayed){
      const commands=Array.isArray(data.desktopActions)?data.desktopActions.slice(0,3):parseDesktopDirectives(raw);
      for(const command of commands){const safe=validateDesktopWindow(command);if(safe)applyDesktopWindowCommand(safe,'Aura');}
    }
    plan=createPerformancePlan(protocolLeak?desktopText('No confirmed result. I need to check the terminal.','Jag fick inget bekräftat resultat. Det behöver jag kontrollera i terminalen.'):raw,{enabled:!protocolLeak&&!data.degraded&&!data.replayed});
    for(const part of plan.parts)for(const cue of part.cues||[])if(cue.type==='focus'){cue.explicitWindow=true;if(cue.value==='mission')cue.explicitBoard=true;}
    if (plan.parts.some(part => part.cues.some(cue => cue.type === 'open' && cue.value === 'code'))) setIde(true);
    answer=plan.text;
    const meta = [data.degraded ? 'status reply, no model answered' : null, data.modelUsed || [data.provider, data.model].filter(Boolean).join('/'), `${((performance.now() - started) / 1000).toFixed(1)} s`].filter(Boolean).join(' · ');
    thinking.remove(); message('assistant', answer, meta);
    if (data.degraded) {
      // Opening the existing picker is local UI only. It never submits the failed turn.
      const pop = $('modelPop');
      if (pop && $('modelBtn')) { pop.hidden = false; $('modelBtn').setAttribute('aria-expanded', 'true');
        await header(); fillModels(currentModel?.provider, currentModel?.model);
        $('modelState').textContent = desktopText('Selected model could not answer. Choose a model; the previous message is saved.','Vald modell kunde inte svara. Välj modell; förra meddelandet är sparat.');
      }
    }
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
  // Each completed answer is played before the next queued turn.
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
    const response=await fetch('/api/aura/workbench/mcp/calls',{cache:'no-store',signal:AbortSignal.timeout(6000)});
    if(!response.ok)throw Error('HTTP '+response.status);
    const data=await response.json();
    if(data.success!==true||!Array.isArray(data.calls))throw Error('MCP receipts unavailable');
    setBoardLive('calls',data.calls);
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
  } catch (error) { boardLive.errors.calls=String(error.message||error);renderLiveWorkbench(); }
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
  choose.addEventListener('change',()=>{workLayoutPinned=true;try{localStorage.setItem('jaco.stage.layout','work');}catch{}chooseWorkspaceTerminal(choose.value);showWork();saveWorkspaceLayout();});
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
    setBoardLive('terminals',data.terminals);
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
    if(desktopReady&&PANELS[preferredTerminal]&&presentedTerminal!==preferredTerminal)selectWorkTerminal(preferredTerminal);
    updateWorkspaceChoices();gallery?.refreshApps();
  } catch (error) {
    if (detachedTerminal !== null) $('inspectionStatus').textContent = 'Terminal connection unavailable.';
    else {boardLive.errors.terminals=String(error.message||error);renderLiveWorkbench();}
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
        if (!replay && /FAIL|BLOCK|STOP|ABORT|ERROR/i.test(ev.type || '')) announceStop(text);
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

// ---------- Desktop owns the shared runtime choice (POST /api/aura/model) ----------
const modelLabel = c => c ? `${c.provider} / ${String(c.model || '').replace(/^models\//, '')}` : 'no model chosen';
let modelChoices = [], currentModel = null, modelHeaderRevision = 0;
// One init state at a time (c-6608ec46): connecting, ready or error with its exact
// cause and one retry. Controls are disabled with the reason, never silently dead.
function applyInitView(state, cause = '') {
  const view = desktopInitView(state, cause, document.documentElement.lang);
  document.body.dataset.initState = view.state;
  $('status').textContent = view.statusText;
  const label = $('auraCameraStatus'); if (label) label.textContent = view.auraLabel;
  $('auraButton')?.setState?.(view.auraButtonState);
  $('auraButton')?.setAttribute?.('state', view.auraButtonState);
  if (view.state === 'ready') $('callAura')?.setState?.('idle');
  const banner = $('initBanner');
  if (banner) { $('initCause').textContent = view.explanation; banner.hidden = !view.showRetry; }
  for (const el of document.querySelectorAll('button, input, select')) {
    if (el.id === 'initRetry') continue;
    if (view.controlsDisabled && !el.disabled) {
      el.disabled = true; el.dataset.initDisabled = '1';
      if (view.explanation && !el.title) { el.title = view.explanation; el.dataset.initTitle = '1'; }
    } else if (!view.controlsDisabled && el.dataset.initDisabled === '1') {
      el.disabled = false; delete el.dataset.initDisabled;
      if (el.dataset.initTitle === '1') { el.title = ''; delete el.dataset.initTitle; }
    }
  }
}
async function header({ init = false } = {}) {
  const revision = ++modelHeaderRevision;
  if (init) applyInitView('connecting');
  const result = await runDesktopInit(async () => {
    const response = await fetch('/api/aura/model', { cache: 'no-store', signal: AbortSignal.timeout(DESKTOP_INIT_TIMEOUT_MS) });
    if (!response.ok) throw new Error(desktopText('GET /api/aura/model returned HTTP ','GET /api/aura/model svarade HTTP ') + response.status);
    const p = await response.json();
    if (revision !== modelHeaderRevision) return;
    // Account connection and model selection are distinct. One canonical choice
    // is displayed here; each answer's receipt shows the model that actually ran.
    currentModel = p?.choice || null;
    modelChoices = (p?.choices || []).filter(c => Array.isArray(c.models) && c.models.length);
    $('auraModel').textContent = modelLabel(currentModel);
    $('modelBtn').textContent = 'Model: ' + (currentModel ? String(currentModel.model).replace(/^models\//, '').slice(0, 28) : 'none');
  },{language:document.documentElement.lang});
  if (!init && revision !== modelHeaderRevision) return result;
  if (result.state === 'ready') {
    if (init) applyInitView('ready'); else $('status').textContent = 'Connected';
  } else if (init) applyInitView('error', result.cause);
  else $('status').textContent = 'Runtime not reachable: ' + result.cause;
  return result;
}
window.__jacoDesktopRetry = () => { void header({ init: true }); };
if (!window.__jacoDesktopInitGuard) $('initRetry')?.addEventListener('click', () => window.__jacoDesktopRetry());
function fillModels(provider, model) {
  const sel = $('modelProvider'), names = $('modelName');
  sel.replaceChildren(...modelChoices.map(c => new Option((c.label || c.provider) + (c.usable ? '' : ' (' + (c.unavailableReason || 'Unavailable') + ')'), c.provider, false, c.provider === provider)));
  const chosen = modelChoices.find(c => c.provider === sel.value) || modelChoices[0];
  names.replaceChildren(...(chosen?.models || []).map(m => new Option(String(m).replace(/^models\//, ''), m, false, m === model)));
  $('modelUse').disabled = !chosen?.usable || !names.value;
  if(chosen && !chosen.usable) $('modelState').textContent = chosen.unavailableReason || 'Unavailable';
}
$('modelBtn').addEventListener('click', async () => {
  const pop = $('modelPop'), open = pop.hidden;
  pop.hidden = !open; $('modelBtn').setAttribute('aria-expanded', String(open));
  if (open) { await header(); fillModels(currentModel?.provider, currentModel?.model); $('modelState').textContent = modelLabel(currentModel); }
});
$('modelProvider').addEventListener('change', () => fillModels($('modelProvider').value, null));
$('modelUse').addEventListener('click', async () => {
  const provider = $('modelProvider').value, model = $('modelName').value;
  if (!provider || !model || !modelChoices.find(c=>c.provider===provider)?.usable) return;
  $('modelUse').disabled = true; $('modelState').textContent = 'Checking that it answers…';
  try {
    const choice=await selectDesktopModel(provider,model);
    dispatchEvent(new Event('jaco:model-changed'));
    await header();
    if(currentModel?.provider!==provider||currentModel?.model!==model)throw Error('MODEL_NOT_CONFIRMED');
    $('modelState').textContent = 'Active: ' + modelLabel(choice);
    message('system', `Aura now thinks with ${modelLabel(choice)}.`);
  } catch (error) { $('modelState').textContent = 'Selection not confirmed: ' + (error?.message || error); }
  finally { $('modelUse').disabled = !modelChoices.find(c=>c.provider===$('modelProvider').value)?.usable || !$('modelName').value; }
});
addEventListener('click', e => { if (!$('modelPop').hidden && !e.target.closest('.model-box')) { $('modelPop').hidden = true; $('modelBtn').setAttribute('aria-expanded', 'false'); } });

// ---------- The IDE beside Aura (same origin, local only) ----------
const savedSplit = (() => { try { return Number(localStorage.getItem('jaco.stage.split')) || 0; } catch { return 0; } })();
if (savedSplit >= 320) document.documentElement.style.setProperty('--split', savedSplit + 'px');
function setIde(open) {
  if(gallery){if(open)gallery.open('ide');else gallery.visibility('ide','closed');return;}
  if ($('idePane').hidden === !open) return;
  if (open) {markConversation();aura.setCompact(true);}
  $('idePane').hidden = !open; document.body.classList.toggle('split', open);
  $('ideToggle').setAttribute('aria-pressed', String(open));
  $('ideToggle').textContent = open ? 'Full Aura' : 'Open IDE';
  if (!open) aura.setCompact(false);
  if (open && !$('ideFrame').src) $('ideFrame').src = '/ide?view=code';
  saveWorkspaceLayout();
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
    saveWorkspaceLayout();
  };
  $('ideResize').addEventListener('pointermove', move); $('ideResize').addEventListener('pointerup', up);
});


// Independent desktop windows. The existing stage nodes are mounted only once;
// the window manager never starts/stops missions or creates duplicate chat sessions.
function createGalleryDesktop(){
  const desktop=$('galleryDesktop'),wins=new Map();let z=1,activeId=null;
  const specs={...DESKTOP_APPS,mission:{...DESKTOP_APPS.mission,title:label('Intelligence Connect','Intelligens Connect')}};
  function label(en,sv){
    try {return localStorage.getItem('jaco:aura:ui-language:v1')==='sv'?sv:en;} catch {return en;}
  }
  const approvalItems=new Map(), approvalState=new Map();
  let approvalLoading=false, approvalFresh=false, selectedApproval=null;
  const approvalSpec={title:label('Decisions and blockers','Beslut och hinder'),icon:'terminal',w:560,h:450};
  const approvalLabels={approve:label('Approve','Godkänn'),confirm:label('Confirm','Bekräfta'),resume:label('Resume','Återuppta'),reject:label('Reject','Avvisa'),cancel:label('Cancel','Avbryt')};

  const icons={grid:'\u25a6',person:'\u25cf',chat:'\u25a4',plan:'\u25ce',terminal:'>_',folder:'\u25b0',agents:'\u25c8',plug:'\u2295',code:'</>',web:'\u25cb',settings:'\u2699',screen:'\u25a3'};
  const appGroups=['Providers','Workspace','System'].map(name=>({name,ids:Object.keys(specs).filter(id=>specs[id].group===name)}));
  const iconPaths={
    grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    person:'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21v-2a7 7 0 0 1 7-7h2a7 7 0 0 1 7 7v2',
    chat:'M4 4h16v13H9l-5 4z M8 8h8 M8 12h5',

    terminal:'M3 5h18v14H3z M7 9l4 3-4 3 M13 15h4',
    folder:'M3 6h7l2 3h9v11H3z',
    agents:'M4 20v-6 M10 20V4 M16 20V9 M22 20v-8',
    plug:'M9 3v6 M15 3v6 M7 9h10v3a5 5 0 0 1-10 0z M12 17v4',
    code:'M8 7l-5 5 5 5 M16 7l5 5-5 5 M14 4l-4 16',
    web:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c5 5 5 13 0 18-5-5-5-13 0-18',
    settings:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2',
    screen:'M3 4h18v12H3z M12 16v4 M7 20h10'
  };
  function appIcon(kind){
    if(kind==='plan')return gameboardMark(36);
    if(['chatgpt','claude','gemini','codex'].includes(kind)){
      const node=elem('span','provider-brand-icon');
      const labels={chatgpt:'GPT',claude:'C',gemini:'G',codex:'Cx'};
      const fallback=elem('span','provider-brand-fallback',labels[kind]);
      const img=elem('img','provider-brand-image');img.alt='';img.src='/branding/provider-'+kind+'.png';
      img.addEventListener('load',()=>{fallback.hidden=true;});
      img.addEventListener('error',()=>{img.hidden=true;fallback.hidden=false;});
      node.append(fallback,img);return node;
    }
    if(!document.createElementNS)return elem('span','gallery-icon',icons[kind]||'>_');
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
    svg.setAttribute('class','gallery-icon');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    path.setAttribute('d',iconPaths[kind]||iconPaths.terminal);path.setAttribute('fill','none');path.setAttribute('stroke','currentColor');path.setAttribute('stroke-width','1.65');path.setAttribute('stroke-linecap','round');path.setAttribute('stroke-linejoin','round');svg.append(path);return svg;
  }
  function elem(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;}
  function action(label,fn,cls=''){const b=elem('button',cls,label);b.type='button';b.addEventListener('click',fn);return b;}
  async function get(url){const r=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('HTTP '+r.status);const data=await r.json();if(data.success===false)throw Error(data.error||'Unavailable');return data;}
  function focusWindow(w,{background=false}={}){
    if(w.state!=='open')return;
    const chat=wins.get('chat');
    // Working windows remain visible behind an open chat. An explicit approval
    // can still take priority, and minimizing chat is always respected.
    if(!background||chat?.state!=='open')activeId=w.id;
    w.el.style.zIndex=String(++z);
    if(chat?.state==='open'&&w!==chat&&w.id!=='approvals')chat.el.style.zIndex=String(++z);
    const approval=wins.get('approvals');
    if(background&&activeId==='approvals'&&approval?.state==='open')approval.el.style.zIndex=String(++z);
    for(const entry of wins.values())entry.el.dataset.active=String(entry.id===activeId);
    running();
  }
  function nextFocus(){
    const next=[...wins.values()].filter(w=>w.state==='open').sort((a,b)=>Number(b.el.style.zIndex||0)-Number(a.el.style.zIndex||0))[0];
    activeId=null;
    if(next)focusWindow(next);else running();
  }
  const taskButtons=new Map();
  function running(){
    const host=$('galleryRunning');
    $('taskGallery').setAttribute('aria-pressed',String(activeId==='apps'&&wins.get('apps')?.state==='open'));
    for(const [id,w] of wins){
      if(id==='apps'||id==='approvals'||w.state==='closed'){
        const button=taskButtons.get(id);if(button){button.remove();taskButtons.delete(id);}
        continue;
      }
      let button=taskButtons.get(id);
      if(!button){button=makeDesktopTaskButton(document,w.title,()=>toggle(id));if(id==='mission')button.append(gameboardMark(20));taskButtons.set(id,button);host.append(button);}
      desktopTaskButtonState(button,activeId===id,w.state);
      button.title=w.state==='minimized'?'Restore '+w.title:'Switch to '+w.title;
    }
  }
  function visibility(id,state){
    const w=wins.get(id);if(!w)return;
    w.state=state;w.el.hidden=state!=='open';
    if(id==='aura'){
      aura.setCompact(state!=='open');

    }
    if(id==='mission')boardWindow=state;
    if(w.sharedFrame&&state!=='open')w.sharedFrame.remove();
    if(state==='open'){w.refreshData?.();if(id==='approvals')renderApprovalQueue(w.body);}
    if(state!=='open'&&activeId===id)nextFocus();else running();
    if(gallery&&(id==='mission'||id==='ide'))saveWorkspaceLayout();
  }
  // A focused view may change the saved presentation context only. Reject messages
  // from unrelated windows/origins and keep all runtime authorization unchanged.
  addEventListener('message',event=>{
    if(!event.source||event.origin!==location.origin||event.data?.type!=='jaco:workspace-goal')return;
    const source=['mission','lab'].find(id=>wins.get(id)?.sharedFrame?.contentWindow===event.source&&wins.get(id)?.state==='open');
    const goalId=event.data.goalId;
    if(!source||typeof goalId!=='string'||!goalId||goalId.length>180||!desktopReady)return;
    const w=activeDesktop();if(!w||w.layout.planId===goalId)return;
    desktopState=saveDesktopWorkspaceLayout(desktopState,w.id,{...w.layout,planId:goalId});
    persistDesktop();lastPlan=null;missionActions=[];boardKey='';renderBoard(null,[]);updateWorkspaceChoices();void refreshBoard();
    for(const id of ['mission','lab'])if(id!==source&&wins.get(id)?.state==='open')wins.get(id).refreshData?.();
  });
  function mount(id,host){
    if(id==='approvals'){renderApprovalQueue(host);return;}
    if(id==='apps'){renderGallery(host);return;}
    if(['chatgpt','claude','gemini','codex'].includes(id)){providerView(id,host);return;}
    if(id==='workspaces'){host.append($('workspaceSwitcher'));return;}
    if(id==='settings'){
      host.append(elem('h2','gallery-heading','System settings'),elem('p','gallery-subtitle','Connection, model and appearance.'));
      const group=elem('div','settings-group');group.append($('setupBtn'),$('desktopModelBox'),
        action('API Vault',()=>openSetup('vault')),$('desktopMotionBox'));
      const language=elem('select','');
      language.setAttribute('aria-label','Language / Språk');
      for(const [id,title] of [['en','English'],['sv','Svenska']]){
        const option=elem('option','',title);option.value=id;language.append(option);
      }
      language.value=label('en','sv');
      language.addEventListener('change',async()=>{
        const value=language.value;
        try{
          const r=await fetch('/api/aura/operator-language',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({language:value})});
          if(!r.ok)throw Error();
          localStorage.setItem('jaco:aura:ui-language:v1',value);
          group.append(elem('p','gallery-subtitle',value==='sv'?'Sparat. Öppna Desktop igen för att använda svenska.':'Saved. Reopen Desktop to apply English.'));
        }catch{group.append(elem('p','task-blocker','Language setting not confirmed.'));}
      });
      group.append(language);host.append(group);return;
    }
    if(id==='remote'){host.append(elem('p','gallery-subtitle','Connect to your computer using the configured remote desktop service.'),$('remoteWindow'),$('remoteDone'));return;}
    if(id==='aura'){
      const controls=$('auraCallControls');controls.replaceChildren();
      controls.append(action('Chat',()=>open('chat')));
      host.append($('aura'),controls);
      return;
    }
    if(id==='chat'){host.append($('log'),$('composer'),$('voiceNote'),$('stageAlert'));return;}
    if(id==='mission'||id==='lab'){
      const w=wins.get(id),frame=document.createElement('iframe');
      frame.className='shared-workspace-frame';
      frame.title=specs[id].title;
      w.sharedFrame=frame;
      w.refreshData=()=>{
        // Only a presentation route. The existing runtime API remains authoritative.
        const selected=activeDesktop()?.layout;
        const plan=selected?selected.planId:'@active';
        const src=focusedWorkspaceUrl(id==='mission'?'intelligence-connect':'cognitive-lab',plan);
        if(frame.getAttribute('src')!==src)frame.setAttribute('src',src);
        if(!frame.isConnected)host.append(frame);
      };
      return;
    }
    if(id==='ide'){const frame=$('ideFrame');host.append(frame);if(!frame.getAttribute('src'))frame.src='/ide?view=code';return;}
    if(id==='files'){fileView(host);return;}
    if(id==='agents'){dataView(host,'agents');return;}
    if(id==='plugins'){dataView(host,'plugins');return;}
    if(PANELS[id]){
      const h=holo(id);host.append(h.el);h.el.hidden=false;h.el.classList.remove('expanded','focus','work-primary');
      if(id==='browser'){const controls=elem('div','gallery-toolbar');controls.append(action('Open separate browser window',()=>openWorkWindow('cdp')));host.append(controls);void refreshTabs();void refreshBrowserView();}
    }
  }
  function open(id,{background=false}={}){
    if(id!=='approvals'&&!Object.hasOwn(specs,id)&&!Object.hasOwn(PANELS,id))return false;
    let w=wins.get(id);
    if(!w){
      const spec=id==='approvals'?approvalSpec:specs[id]||{title:PANELS[id].title,icon:'terminal',w:540,h:360};
      const el=elem('section','gallery-window'),head=elem('header','gallery-title'),body=elem('div','gallery-content');
      el.dataset.app=id;el.setAttribute('aria-label',spec.title);
      const title=elem('strong','',spec.title);
      w={id,el,head,body,title:spec.title,state:'open',max:false,restore:null};
      wins.set(id,w);
      const min=action('\u2212',()=>visibility(id,'minimized')),max=action('\u25a1',()=>maximize(w)),close=action('\u00d7',()=>visibility(id,'closed'));
      min.title='Minimize';max.title='Maximize / restore';close.title='Close';
      min.setAttribute('aria-label','Minimize '+spec.title);max.setAttribute('aria-label','Maximize '+spec.title);close.setAttribute('aria-label','Close '+spec.title);
      if(id==='mission')title.append(gameboardMark(24));
      head.append(title,min,max,close);el.append(head,body);desktop.append(el);
      const bounds=desktop.getBoundingClientRect(),width=Math.min(spec.w,Math.max(240,bounds.width-24)),height=Math.min(spec.h,Math.max(160,bounds.height-24));
      const offset=(wins.size-1)%5*24;
      el.style.width=width+'px';el.style.height=height+'px';el.style.left=Math.max(0,Math.min(18+offset,bounds.width-width))+'px';el.style.top=Math.max(0,Math.min(12+offset,bounds.height-height))+'px';
      if(id==='aura')el.style.left=Math.max(0,bounds.width-width-16)+'px';
      el.addEventListener('pointerdown',()=>focusWindow(w));head.addEventListener('dblclick',e=>{if(!e.target.closest('button'))maximize(w);});
      head.addEventListener('pointerdown',e=>{
        if(e.button!==0||e.target.closest('button')||w.max)return;
        e.preventDefault();head.setPointerCapture(e.pointerId);
        const x=e.clientX,y=e.clientY,left=el.offsetLeft,top=el.offsetTop;
        const move=ev=>{const b=desktop.getBoundingClientRect();el.style.left=Math.max(0,Math.min(b.width-el.offsetWidth,left+ev.clientX-x))+'px';el.style.top=Math.max(0,Math.min(b.height-34,top+ev.clientY-y))+'px';};
        const done=ev=>{head.removeEventListener('pointermove',move);head.removeEventListener('pointerup',done);head.removeEventListener('pointercancel',done);
          if(ev.type==='pointercancel'||Math.abs(ev.clientX-x)+Math.abs(ev.clientY-y)<8)return;
          const b=desktop.getBoundingClientRect();
          if(ev.clientY-b.top<=12){maximize(w);return;}
          if(ev.clientX-b.left<=16||b.right-ev.clientX<=16){
            const leftSide=ev.clientX-b.left<=16;
            Object.assign(el.style,{left:leftSide?'0px':(b.width/2)+'px',top:'0px',width:(b.width/2)+'px',height:b.height+'px'});
          }
        };
        head.addEventListener('pointermove',move);head.addEventListener('pointerup',done);head.addEventListener('pointercancel',done);
      });
      if(id==='approvals'){
        el.style.borderColor='#773c45';el.style.boxShadow='0 0 25px 3px rgba(180,35,48,.22)';
        if(!reduceMotion&&typeof el.animate==='function')w.approvalPulse=el.animate([{boxShadow:'0 0 14px 1px rgba(180,35,48,.13)'},{boxShadow:'0 0 36px 5px rgba(180,35,48,.34)'}],{duration:2200,direction:'alternate',iterations:Infinity,easing:'ease-in-out'});
        close.title=label('Minimize pending decisions','Minimera väntande beslut');
      }
      mount(id,body);
    }
    visibility(id,'open');focusWindow(w,{background});return true;
  }
  function maximize(w){
    if(w.max){Object.assign(w.el.style,w.restore);w.max=false;w.el.classList.remove('maximized');return;}
    w.restore={left:w.el.style.left,top:w.el.style.top,width:w.el.style.width,height:w.el.style.height};w.max=true;
    Object.assign(w.el.style,{left:'0px',top:'0px',width:'100%',height:'100%'});w.el.classList.add('maximized');
  }
  function renderGallery(host){
    const needsSetup=$('setupBtn').dataset.incomplete==='true',key='catalog-v5:'+needsSetup;
    if(host.dataset.apps===key)return;host.dataset.apps=key;
    host.replaceChildren(elem('p','gallery-subtitle','Choose an application to open. Running windows appear in the taskbar.'));
    for(const group of appGroups){
      const section=elem('section','gallery-group'),grid=elem('div','gallery-grid');
      section.append(elem('h2','gallery-group-label',group.name),grid);
      for(const id of group.ids){
        const spec=specs[id],b=action('',()=>open(id),'gallery-tile');
        b.dataset.launchApp=id;b.setAttribute('aria-label',spec.title);
        b.append(appIcon(spec.icon),elem('span','',spec.title));
        if(id==='settings'&&needsSetup)b.append(elem('small','gallery-setup-needed','Setup required'));
        grid.append(b);
      }
      host.append(section);
    }
  }
  function providerView(id,host){
    const isPlan=id==='chatgpt',provider=id==='claude'?'anthropic':id;
    const PLAN='/api/aura/workbench/chatgpt-plan';
    const title=elem('div','provider-heading');title.append(appIcon(id),elem('h2','',specs[id].title));
    const status=elem('p','provider-state','Checking connection...');status.setAttribute('role','status');
    const info=elem('p','gallery-subtitle'),select=elem('select','provider-model');
    select.setAttribute('aria-label','Model');
    const actions=elem('div','provider-actions'),extra=elem('div','provider-section'),feedback=elem('p','provider-feedback');
    feedback.setAttribute('role','status');host.append(title,status,info,select,actions,extra,feedback);
    let busy=false,loading=false,state=null,planState=null,watch=0,codexLoginUrl=null;
    async function post(url,body={}){
      const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
      const data=await res.json().catch(()=>({}));
      if(!res.ok||data.success!==true)throw Error(String(data.error||'HTTP '+res.status));
      return data;
    }
    const safeGet=url=>get(url).catch(()=>null);
    const section=(heading,content)=>{const block=elem('div','provider-section');block.append(elem('strong','',heading),content);return block;};
    function external(label,url){
      const link=elem('a','provider-link',label);link.href=url;link.target='_blank';link.rel='noopener noreferrer';return link;
    }
    async function run(fn){
      if(busy)return;
      busy=true;feedback.textContent='Working...';draw();
      try{feedback.textContent=String(await fn()||'Request completed.');}
      catch(e){feedback.textContent='Not verified: '+String(e.message||e).slice(0,200);}
      finally{busy=false;await refresh();}
    }
    function btn(label,fn,disabled=false){const b=action(label,fn);b.disabled=busy||disabled;return b;}
    function login(){
      // The OAuth page must be in an actual provider-controlled browser window.
      const popup=window.open('','_blank');if(!popup){feedback.textContent='Allow popups to continue.';return;}
      void run(async()=>{
        try{
          const r=await post(PLAN+'/login');
          const url=new URL(r.url);if(url.origin!=='https://auth.openai.com')throw Error('UNEXPECTED_AUTH_ORIGIN');
          popup.opener=null;popup.location.replace(url.href);
          clearTimeout(watch);let checks=0;
          const poll=async()=>{if(++checks>120||wins.get(id)?.state==='closed')return;await refresh();if(state?.account==='WAITING')watch=setTimeout(poll,2500);};
          watch=setTimeout(poll,2500);
          return 'Complete sign-in on OpenAI. This window will check the result.';
        }catch(e){popup.close();throw e;}
      });
    }
    async function useSelected(){
      const model=select.value;
      if(!state?.models.some(m=>m.id===model))throw Error('MODEL_NOT_DISCOVERED');
      if(isPlan){
        await selectChatGPTPlan(model);
      }else{
        await selectDesktopModel(provider,model);
      }
      dispatchEvent(new Event('jaco:model-changed'));return (isPlan?label('Selected for chat and missions: ','Vald för chatt och uppdrag: '):'Selected for Aura: ')+model;
    }
    function draw(){
      if(!state)return;
      const selected=select.value;
      status.textContent=state.account.replaceAll('_',' ');
      status.dataset.ready=String(['CONNECTED','API_AVAILABLE'].includes(state.account));
      info.textContent=isPlan?(planState?.use?.enabled?(planState.use.backgroundAllowed===true?label('Selected for chat and missions.','Vald för chatt och uppdrag.'):label('Chat only. Choose below to use this model for chat and missions.','Endast chatt. Välj nedan för att använda modellen för chatt och uppdrag.')):label('Choose a model for chat and missions. Separate from the ChatGPT plugin.','Välj modell för chatt och uppdrag. Separat från ChatGPT-pluginet.')):
        id==='codex'?'ChatGPT (Codex) CLI on this computer. The Codex CLI holds its own sign-in; JACO never sees the token, and observed sign-in is not a model-access test.':
        'API credentials and account sign-in are distinct. Model discovery is not an inference test.';
      select.replaceChildren(...state.models.map(m=>new Option(m.label,m.id)));
      if(state.models.some(m=>m.id===selected))select.value=selected;
      else if(isPlan&&planState?.use?.model)select.value=planState.use.model;
      else if(state.defaultModel)select.value=state.defaultModel;
      select.disabled=busy||!state.models.length;select.hidden=id==='codex';
      actions.replaceChildren();
      if(isPlan){
        if(state.account==='CONNECTED'){
          actions.append(btn(label('Use for chat and missions','Använd för chatt och uppdrag'),()=>void run(useSelected),!state.models.length),
            btn('Test response',()=>void run(async()=>{const r=await post(PLAN+'/test',{model:select.value});if(!r.verifiedAt)throw Error('NO_RESPONSE_RECEIPT');return 'Model response verified: '+r.model+' at '+new Date(r.verifiedAt).toLocaleTimeString();}),!state.models.length),
            btn('Refresh models',()=>void run(async()=>{await post(PLAN+'/models');return 'Models refreshed.';})));
        }else actions.append(btn('Sign in with ChatGPT',login,state.account==='WAITING'));
        const relay=linkContactState({success:true,state:state.relay},label('en','sv'));
        extra.replaceChildren(elem('p','gallery-subtitle',label('Selecting the model covers chat and missions, including background work and paired devices. Requests count toward your plan.','Modellvalet gäller chatt och uppdrag, även i bakgrunden och från parkopplade enheter. Anrop räknas mot din plan.')),section('JACO Link / ChatGPT plugin',elem('p','gallery-subtitle','Local relay: '+state.relay+'. '+relay.message+' A paired relay does not prove that the ChatGPT plugin can invoke Aura.')),
          external('Open ChatGPT ? manage JACO plugin','https://chatgpt.com/'),
          external('Open JACO remote control','https://jacocode.com/link/remote.html'));
        if(planState?.use?.enabled)actions.append(btn(label('Stop using ChatGPT plan','Sluta använda ChatGPT-planen'),()=>void run(async()=>{const r=await post(PLAN+'/use',{enabled:false,model:planState.use.model,backgroundAllowed:false});if(r.use?.enabled!==false||r.use.backgroundAllowed!==false)throw Error('PLAN_STOP_NOT_CONFIRMED');dispatchEvent(new Event('jaco:model-changed'));return label('ChatGPT plan disabled.','ChatGPT-planen avstängd.');})));
        if(relay.action==='connect')extra.append(btn(label('Connect computer','Koppla datorn'),()=>void run(async()=>{
          await post('/api/aura/workbench/link/start');
          return label('Pairing started. Confirm the code in Integrations.','Parkoppling startad. Godkänn koden under Integrations → Koppla datorn.');
        })));
        if(state.verifiedAt)extra.append(elem('small','gallery-subtitle','Last model response: '+new Date(state.verifiedAt).toLocaleString()));
      }else if(id==='codex'){
        if(!state.cliInstalled){
          extra.replaceChildren(section('Codex CLI not installed',elem('p','gallery-subtitle','The codex command was not found on this computer (CLI_NOT_INSTALLED). Install it, then choose Check status: npm i -g @openai/codex')));
        }else if(!state.cliLoggedIn){
          actions.append(btn('Sign in with Codex',()=>void run(async()=>{
            const r=await post('/api/aura/workbench/brains/codex/login');
            const url=r.login?.url||null;
            if(url){const u=new URL(url);if(!['auth.openai.com','chatgpt.com'].includes(u.hostname))throw Error('UNEXPECTED_AUTH_ORIGIN');codexLoginUrl=u.href;}
            return codexLoginUrl?'Complete sign-in on OpenAI, then choose Check status.':'Sign-in started in the Codex CLI. Complete it in the browser it opens, then choose Check status.';
          })));
          extra.replaceChildren(section('Codex CLI',elem('p','gallery-subtitle','Installed, but not signed in'+(state.detail?' ('+state.detail+')':'')+'. Sign in with your ChatGPT account through the Codex CLI.')));
          if(codexLoginUrl)extra.append(external('Open Codex sign-in page',codexLoginUrl));
        }else{
          extra.replaceChildren(section('Codex CLI',elem('p','gallery-subtitle','Sign-in observed via codex login status. Model access not verified.'+(state.cliRegistered?' Registered as provider codex-cli in JACO.':' Not registered as a JACO provider yet.'))));
        }
      }else{
        if(state.account==='API_AVAILABLE')actions.append(btn('Use in Aura',()=>void run(useSelected),!state.models.length),
          btn('Test API connection',()=>void run(async()=>{const r=await post('/api/aura/workbench/providers/'+provider+'/probe');if(r.receipt?.ok!==true)throw Error(r.receipt?.error||'PROVIDER_PROBE_FAILED');return 'Model-list request verified: HTTP '+r.receipt.status+' ('+r.receipt.latencyMs+' ms).';})));
        actions.append(btn('Configure API key',()=>openSetup('brain')));
        if(id==='claude'){
          extra.replaceChildren(section('Claude subscription',elem('p','gallery-subtitle','Third-party subscription access is not approved by the existing runtime. Use the supported Anthropic API connection.')),
            external('Open Anthropic Console','https://console.anthropic.com/'),external('Open Claude account','https://claude.ai/'));
        }else{
          extra.replaceChildren(section('Google account',elem('p','gallery-subtitle',state.cliInstalled?'Gemini CLI is installed. '+(state.cliLoggedIn?'Login observed.':'Entitlement not verified.'):'Gemini CLI is not installed; Google OAuth is not available in JACO.')),
            external('Open Google AI Studio','https://aistudio.google.com/'),external('Open Gemini account','https://gemini.google.com/'));
        }
      }
      actions.append(btn('Check status',()=>void refresh()));
    }
    async function refresh(){
      if(loading)return;loading=true;
      try{
        if(isPlan){
          const [plan,link]=await Promise.all([safeGet(PLAN),safeGet('/api/aura/workbench/link/status')]);
          planState=plan;state=providerDesktopStatus(id,{plan,link});
        }else{
          const [models,brains]=await Promise.all([safeGet('/api/aura/chat/models'),safeGet('/api/aura/workbench/brains')]);
          state=providerDesktopStatus(id,{models,brains});
        }
        draw();
      }finally{loading=false;}
    }
    const w=wins.get(id);if(w)w.refreshData=()=>void refresh();
    void refresh();
  }
  function fileView(host){
    let rel='',epoch=0;
    const bar=elem('div','gallery-toolbar'),where=elem('span','gallery-path'),list=elem('div','gallery-list'),preview=elem('pre','gallery-file-preview');
    bar.append(action('Up',()=>{if(rel){rel=rel.split('/').slice(0,-1).join('/');void load();}}),action('Refresh',()=>void load()),where);host.append(bar,list,preview);
    async function load(){
      const request=++epoch;list.replaceChildren(elem('p','','Loading local project...'));preview.textContent='';
      try{
        const [project,data]=await Promise.all([get('/api/aura/workbench/project'),get('/api/aura/workbench/tree?path='+encodeURIComponent(rel))]);
        if(request!==epoch)return;
        where.textContent=project.root+(rel?'/'+rel:'');list.replaceChildren();
        for(const entry of (data.entries||[]).slice(0,400)){
          const b=action((entry.kind==='directory'?'\u25b0 ':'\u00b7 ')+entry.name,async()=>{
            if(entry.kind==='directory'){rel=entry.path;void load();return;}
            const rev=++epoch;preview.textContent='Loading file...';
            try{const f=await get('/api/aura/workbench/file?path='+encodeURIComponent(entry.path));if(rev===epoch)preview.textContent=typeof f.content==='string'?f.content.slice(0,50000):'Preview unavailable; open in IDE.';}catch(e){if(rev===epoch)preview.textContent='Could not read: '+e.message;}
          },'gallery-file');list.append(b);
        }
      }catch(e){if(request===epoch)list.replaceChildren(elem('p','','Unavailable: '+e.message));}
    }void load();
  }
  function renderTaskProgress(host,data){
    const summary=summarizeTaskProgress(data);
    const panel=elem('section','task-progress');
    panel.append(elem('h3','task-progress-heading','Task progress'));
    const overview=elem('div','task-overview');
    for(const c of summary.counts){
      const metric=elem('div','task-metric');metric.dataset.status=c.status;
      metric.append(elem('strong','',String(c.value)),elem('span','',c.status));overview.append(metric);
    }
    if(summary.counts.length)panel.append(overview);
    if(!summary.active.length)panel.append(elem('p','gallery-subtitle','No open missions in the current snapshot.'));
    for(const m of summary.active){
      const card=elem('article','task-progress-card');
      const heading=elem('div','task-progress-heading-row');
      heading.append(elem('strong','task-state',m.blocked?'BLOCKED (preflight)':m.status),elem('span','gallery-subtitle',m.phase));
      if(m.blocked)heading.dataset.blocked='true';
      card.append(heading,elem('div','task-goal',m.goal));
      if(m.verified!==null&&m.failed!==null){
        const n=m.verified+m.failed;
        const legend=elem('div','task-progress-legend');
        legend.append(elem('span','task-good',m.verified+' verified actions'),elem('span','task-bad',m.failed+' failed actions'));
        card.append(legend);
        if(n>0){
          const bar=elem('div','task-action-bar');
          bar.setAttribute('role','img');bar.setAttribute('aria-label',m.verified+' verified and '+m.failed+' failed actions');
          const good=elem('div','task-good-segment'),bad=elem('div','task-bad-segment');
          good.style.flex=String(m.verified);bad.style.flex=String(m.failed);bar.append(good,bad);card.append(bar);
        }
      }else card.append(elem('p','gallery-subtitle','Action counters unavailable.'));
      if(m.remaining!==null)card.append(elem('small','gallery-subtitle',m.remaining+' reported remaining actions (not a completion estimate)'));
      if(m.blockers.length)card.append(elem('div','task-blocker',m.blockers.join(' | ')));
      if(m.points.length&&typeof document.createElementNS==='function'){
        const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
        svg.setAttribute('viewBox','0 0 480 126');svg.setAttribute('role','img');
        svg.setAttribute('aria-label','Cumulative outcomes of returned action receipts, ordered by time');
        svg.setAttribute('class','task-receipt-chart');
        const t0=Date.parse(m.points[0].at),t1=Date.parse(m.points[m.points.length-1].at);
        const max=Math.max(1,...m.points.map(p=>Math.max(p.verified,p.failed,p.unknown)));
        const make=(tag,attrs)=>{const e=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));return e;};
        const x=(p,i)=>t1===t0?32+416*(i+1)/m.points.length:32+416*(Date.parse(p.at)-t0)/(t1-t0);
        const y=n=>100-88*n/max;
        for(let i=0;i<=2;i++){const value=max*i/2;svg.append(make('line',{x1:32,y1:y(value),x2:448,y2:y(value),stroke:'#304254','stroke-width':.8}));}
        for(const [key,color] of [['verified','#62c9ae'],['failed','#df8383'],['unknown','#a8b7c8']]){
          if(!m.points.some(p=>p[key]>0))continue;
          const coords=['32,100',...m.points.flatMap((p,i)=>{const prev=i===0?0:m.points[i-1][key];return [x(p,i)+','+y(prev),x(p,i)+','+y(p[key])];})].join(' ');
          svg.append(make('polyline',{points:coords,fill:'none',stroke:color,'stroke-width':2.2,'stroke-linejoin':'round'}));
        }
        const label=(x,y,text,anchor)=>{const el=make('text',{x,y,fill:'#a6bbce','font-size':10,'text-anchor':anchor});el.textContent=text;svg.append(el);};
        label(23,103,'0','end');label(23,15,String(max),'end');
        const time=t=>new Date(t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'});
        label(32,119,time(t0),'start');label(448,119,time(t1),'end');
        card.append(elem('small','gallery-subtitle','Recent action receipts (cumulative, '+m.points.length+' returned)'),svg);
        if(m.points.some(p=>p.unknown>0))card.append(elem('small','gallery-subtitle','Grey: unverified / unknown outcome'));
      }
      card.append(elem('small','gallery-subtitle','Action evidence, not percentage of goal achieved.'));
      panel.append(card);
    }
    if(summary.truncated)panel.append(elem('small','gallery-subtitle','Mission list is truncated by runtime.'));
    host.append(panel);
  }
  // Koppla datorn: the one contact surface in Desktop. Same Link state and
  // routes as IDE Devices (JacoLinkCard) and jacocode.com. A press always
  // reacts at once; AUTH_REQUIRED shows the exact action, never silence.
  function linkContactView(host){
    const box=elem('section','gallery-data-row'),title=elem('strong','','Koppla datorn · JACO Link'),
      line=elem('p','gallery-subtitle','Kontrollerar kopplingen…'),feedback=elem('p','gallery-subtitle');
    feedback.setAttribute('role','status');
    const row=elem('div','provider-actions');
    box.append(title,line,row,feedback);host.append(box);
    let busy=false,poll=0;
    const post=async url=>{
      const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(30000)});
      const data=await res.json().catch(()=>({}));
      if(!res.ok||data.success!==true)throw Error(String(data.error||'HTTP '+res.status));
      return data;
    };
    async function draw(){
      let link=null;
      try{link=await get('/api/aura/workbench/link/status');}
      catch(e){line.textContent=label('Connection status unavailable: ','Kopplingen kunde inte läsas: ')+String(e.message||e).slice(0,160);return;}
      const c=linkContactState(link,label('en','sv'));
      line.textContent=(c.online?'Online · ':'Offline · ')+c.state+' — '+c.message;
      row.replaceChildren();
      if(c.pairing){
        row.append(elem('strong','',c.pairing.code));
        if(c.pairing.approvalUrl){
          const a=elem('a','provider-link',label('Approve on jacocode.com (Google)','Godkänn på jacocode.com (Google)'));a.href=c.pairing.approvalUrl;a.target='_blank';a.rel='noopener noreferrer';row.append(a);
        }
        clearTimeout(poll);poll=setTimeout(()=>void draw(),3000);
      }else if(c.action==='connect'){
        const b=action(link.configured?label('Reconnect computer','Återanslut datorn'):label('Connect computer','Koppla datorn'),async()=>{
          if(busy)return;busy=true;b.disabled=true;feedback.textContent=label('Starting pairing…','Startar parkoppling…');
          try{await post('/api/aura/workbench/link/start');feedback.textContent=label('Pairing started. Confirm the displayed code.','Parkoppling startad. Godkänn koden som visas.');}
          catch(e){feedback.textContent=label('Connection failed: ','Kunde inte koppla: ')+String(e.message||e).slice(0,200);}
          finally{busy=false;await draw();}
        });
        row.append(b);
      }else if(c.online){
        const a=elem('a','provider-link',label('Open JACO Link','Öppna JACO Link'));a.href=link.remoteUrl||'https://jacocode.com/link/remote.html';a.target='_blank';a.rel='noopener noreferrer';row.append(a);
      }
    }
    void draw();
    return draw;
  }
  function dataView(host,kind){
    const status=elem('p','gallery-subtitle'),list=elem('div','gallery-list');
    const refresh=action('Refresh',()=>void load());host.append(refresh);
    if(kind!=='agents')linkContactView(host);
    host.append(status,list);
    let loading=false,observed=null;
    async function load(){
      if(loading)return;
      loading=true;refresh.disabled=true;
      if(!observed)status.textContent='Loading observed runtime state...';
      try{
        const data=kind==='agents'?await getLiveTaskData():await get('/api/aura/workbench/mcp');
        if(data.success!==true)throw Error(data.error||'Runtime returned no successful snapshot');
        if(kind==='agents'&&(!Array.isArray(data.missions)||!data.statusCounts))throw Error('Incomplete mission snapshot');
        const scroll=list.scrollTop;
        list.replaceChildren();
        if(kind==='agents'){
          renderTaskProgress(list,data);
          for(const a of data.agents||[])list.append(elem('div','gallery-data-row',(a.name||a.agentId)+' | '+(a.status||'UNKNOWN')));
          list.append(elem('h3','','Recent missions'));
          for(const m of (data.missions||[]).slice(0,40))list.append(elem('div','gallery-data-row',(m.status||'UNKNOWN')+' | '+String(m.goal||m.id).slice(0,180)));
          observed=data.observedAt||new Date().toISOString();
          status.textContent='Runtime snapshot: '+new Date(observed).toLocaleTimeString();
        }else{
          const providers=dedupeProviders(data.providers||[]);
          for(const p of providers)list.append(elem('div','gallery-data-row',(p.name||p.id)+' | '+(p.status||'UNKNOWN')));
          status.textContent='Observed MCP providers';
          list.append(elem('h3','','Application call contracts'));
          for(const app of desktopAppCatalog(providers)){
            const row=elem('div','gallery-data-row');
            row.append(elem('strong','',app.title),elem('div','',app.command));
            for(const call of app.calls){
              const value=elem('pre','gallery-file-preview',JSON.stringify({name:call.name,args:call.args}));
              row.append(value,elem('small','',call.catalogState+' \u2014 not executed by catalogue'));
            }
            if(app.note)row.append(elem('small','',app.note));
            list.append(row);
          }
        }
        list.scrollTop=scroll;
      }catch(e){status.textContent=(observed?'Stale snapshot; last observed '+new Date(observed).toLocaleTimeString()+'. ':'')+'Unavailable: '+e.message;}
      finally{loading=false;refresh.disabled=false;}
    }
    if(kind==='agents'){
      const w=wins.get('agents');if(w)w.refreshData=()=>void load();
      if(typeof setInterval==='function')setInterval(()=>{if(wins.get('agents')?.state==='open'&&!document.hidden)void load();},15000);
    }
    void load();
  }

  // One desktop queue, never a new window for every entry.
  function renderApprovalQueue(host){
    const list=elem('div','gallery-list');
    const chosen=approvalItems.get(selectedApproval);
    if(chosen){
      list.append(action(label('Back to list','Till listan'),()=>{selectedApproval=null;renderApprovalQueue(host);}));
      const detail=elem('div','');list.append(detail);renderApproval(selectedApproval,detail);
    }else{
      const entries=[...approvalItems.values()];
      for(const [section,group] of [
        [label('Pending decisions','Beslut som väntar'), entries.filter(a=>a.status!=='BLOCKER'&&a.actions?.length)],
        [label('Blockers and recovery','Hinder och återställning'), entries.filter(a=>a.status==='BLOCKER'||!a.actions?.length)],
      ]){
        if(!group.length)continue;
        list.append(elem('h2','gallery-heading',section));
        for(const a of group)list.append(action(a.title||a.id,()=>{selectedApproval=a.id;renderApprovalQueue(host);}));
      }
      if(!entries.length)list.append(elem('p','gallery-subtitle',approvalFresh?label('No decisions or blockers.','Inga beslut eller hinder.'):label('Decisions unavailable.','Kan inte läsa beslut från JACO just nu.')));
    }
    host.replaceChildren(list);
  }
  function refreshApprovalView(){
    const w=wins.get('approvals');
    if(w?.state==='open')renderApprovalQueue(w.body);
    const count=[...approvalItems.values()].filter(a=>a.status!=='BLOCKER'&&a.actions?.length).length;
    approvalButton.textContent=count?label('Decisions (','Beslut (')+count+')':label('Decisions and blockers','Beslut och hinder');
  }

  // Never grant permission from presentation state. All decisions use the server gate.
  function renderApproval(id,host){
    const a=approvalItems.get(id),state=approvalState.get(id);
    if(!a||!state)return;
    const d=a.details&&typeof a.details==='object'?a.details:{};
    const field=(caption,value)=>{
      const row=elem('div','gallery-data-row');
      row.append(elem('strong','',caption),elem('div','',String(value||label('Not reported by runtime','Inte angivet av runtime'))));
      row.style.whiteSpace='pre-wrap';row.style.overflowWrap='anywhere';return row;
    };
    const status=elem('p','',approvalFresh?(a.status==='BLOCKER'?label('MISSION BLOCKED','UPPDRAGET HAR ETT HINDER'):label('DECISION REQUIRED','OPERATÖRSBESLUT KRÄVS')):label('OFFLINE · last known status','ANSLUTNING SAKNAS · senaste kända status'));
    status.setAttribute('role','status');status.style.color='#ffb4ba';
    const panel=elem('div','gallery-list');
    panel.style.fontFamily='ui-monospace, monospace';
    const mission=d.missionIds?.join(', ')||d.missionId||d.mission?.id;
    const target=d.goal||d.mission?.goal||d.objective||d.jobId||d.actionId||mission;
    panel.append(status,field(label('Request','Gäller'),a.title||a.id),field(a.status==='BLOCKER'?label('Blocker','Vad som hindrar uppdraget'):label('Reason','Varför beslut krävs'),a.reason),
      field(label('Blocks','Blockerar'),target||(label('Decision for: ','Beslut för: ')+(a.title||a.id)+(a.reason?' — '+a.reason:''))),
      field(label('Source / risk / status','Källa / risk / status'),[a.source,a.kind,a.risk,a.status].filter(Boolean).join(' / ')));
    if(mission)panel.append(field(label('Mission ID','Uppdrags-ID'),mission));
    if(d.latestReceipt?.error)panel.append(field(label('Latest error','Senaste felet'),d.latestReceipt.error));
    if(a.createdAt)panel.append(field(label('Requested','Begärt'),a.createdAt));
    const missing=[d.error,d.code,d.errorCode,d.latestReceipt?.error,d.latestReceipt?.code].includes('NOVA_MISSION_NOT_FOUND');
    if(missing)panel.append(elem('p','task-blocker',label('Mission missing. Decision unavailable.','Uppdraget finns inte i exekveraren. Beslut kan inte skickas.')));
    const controls=elem('div','gallery-toolbar');
    const choices=Array.isArray(a.actions)?a.actions.filter(x=>Object.hasOwn(approvalLabels,x)):[];
    for(const choice of choices){
      const b=action(approvalLabels[choice],()=>void decideApproval(id,choice));
      b.disabled=!approvalFresh||state.busy||state.submitted||missing;
      controls.append(b);
    }
    panel.append(controls);
    if(!choices.length)panel.append(elem('p','gallery-subtitle',label('No actions available.','Ingen tillgänglig beslutsåtgärd.')));
    if(state.message)panel.append(elem('p','task-blocker',state.message));
    host.replaceChildren(panel);
  }
  async function decideApproval(id,choice){
    const a=approvalItems.get(id),state=approvalState.get(id);
    if(!approvalFresh||!a||!state||state.busy||state.submitted||!a.actions?.includes(choice))return;
    const d=a.details||{};
    if([d.error,d.code,d.errorCode,d.latestReceipt?.error,d.latestReceipt?.code].includes('NOVA_MISSION_NOT_FOUND'))return;

    // Explicit, scoped confirmation; never auto-approve or bypass server policy.
    if(!window.confirm(approvalLabels[choice]+': '+(a.title||a.id)+'\nRisk: '+(a.risk||'UNKNOWN')+'\n'+(a.reason||'')+label('\n\nOnly this request is covered.','\n\nBeslutet gäller endast denna begäran.')))return;
    state.busy=true;state.message=label('Sending decision…','Skickar beslut till runtime…');refreshApprovalView();
    try{
      const data=await api('/api/aura/workbench/approvals/'+encodeURIComponent(a.id)+'/decision',{
        decision:choice,note:'Explicit operator decision from JACO Desktop approval terminal',
        confirmation:buildOperatorConfirmation(id,choice,true,label('I reviewed the scope and risk for: ','Jag har granskat omfattning och risk för: ')+(a.title||a.id))
      });
      assertDecisionReceipt(data,id,choice);
      state.submitted=true;state.message=label('Decision sent. Waiting for verification.','Beslut skickat. Väntar på verifierad uppdatering.');
    }catch(error){state.message=label('Decision unverified: ','Beslutet är inte verifierat: ')+String(error.message||error);}
    finally{state.busy=false;refreshApprovalView();void refreshApprovals();}
  }
  async function refreshApprovals(){
    if(approvalLoading)return;
    approvalLoading=true;
    try{
      const data=await get('/api/aura/workbench/approvals');
      if(data.schema!=='jaco.operator-approval-center/v1'||!Array.isArray(data.items))throw Error('Invalid approval snapshot');
      let changed=!approvalFresh;approvalFresh=true;
      const live=new Set();
      for(const a of data.items){
        if(!a||typeof a.id!=='string'||!a.id||live.has(a.id))continue;
        const id=a.id;live.add(id);
        const previous=approvalItems.get(id);
        approvalItems.set(id,a);
        if(!previous){
          approvalState.set(id,{busy:false,submitted:false,message:''});changed=true;
        }else if(JSON.stringify(previous)!==JSON.stringify(a)){
          const state=approvalState.get(id);if(state&&!state.busy){state.submitted=false;state.message='';}
          changed=true;
        }
      }
      for(const id of approvalItems.keys()){
        if(live.has(id))continue;
        approvalItems.delete(id);approvalState.delete(id);
        if(selectedApproval===id)selectedApproval=null;
        changed=true;
      }
      if(changed)refreshApprovalView();
    }catch(error){
      if(approvalFresh){approvalFresh=false;refreshApprovalView();}
    }finally{approvalLoading=false;}
  }

  function dispatch(input){
    const command=validateDesktopWindow(input);
    if(!command)return {verified:false,error:'DESKTOP_COMMAND_INVALID'};
    const {app,action}=command;
    try{
      if(action==='open'||action==='focus')open(app);
      else {
        const w=wins.get(app);if(!w||w.state==='closed')return {verified:false,app,action,error:'WINDOW_NOT_OPEN'};
        if(action==='close')visibility(app,'closed');
        if(action==='minimize')visibility(app,'minimized');
        if(action==='maximize'){open(app);if(!w.max)maximize(w);}
        if(action==='restore'){open(app);if(w.max)maximize(w);}
      }
      const w=wins.get(app);
      const expected=action==='close'?'closed':action==='minimize'?'minimized':'open';
      const verified=Boolean(w&&w.state===expected&&w.el.hidden===(expected!=='open')&&(action!=='maximize'||w.max)&&(action!=='restore'||!w.max));
      return {app,action,state:w?.state||'missing',maximized:!!w?.max,verified,evidence:'LOCAL_WINDOW_STATE',executedTool:false};
    }catch(error){return {app,action,verified:false,error:String(error?.message||error).slice(0,160)};}
  }
  function isOpen(id){return wins.get(id)?.state==='open';}
  function toggle(id){if(isOpen(id)&&activeId===id)visibility(id,'minimized');else open(id);}
  function bind(id,fn){$(id).addEventListener('click',e=>{e.preventDefault();e.stopImmediatePropagation();fn();},true);}
  desktop.hidden=false;document.body.classList.add('gallery-desktop');
  // Single canonical launcher. Legacy controls remain available to the fallback
  // stage only; they are not alternate entry points in desktop mode.
  for(const id of ['desktopStart','taskAura','taskBoard','taskTerminal','taskIde','workMenu','workFocusBtn','ideToggle','desktopModelBox','desktopMotionBox','setupBtn'])$(id).hidden=true;
  const settingsParking=elem('div','desktop-settings-parking');settingsParking.hidden=true;desktop.append(settingsParking);
  for(const id of ['desktopModelBox','desktopMotionBox','setupBtn']){const el=$(id);el.hidden=false;settingsParking.append(el);}
  bind('taskGallery',()=>toggle('apps'));
  // Keep the existing single conversation; it is available from the launcher,
  // not artificially counted as a running application on startup.
  const approvalButton=makeDesktopTaskButton(document,label('Decisions and blockers','Beslut och hinder'),()=>{toggle('approvals');void refreshApprovals();});
  $('galleryRunning').append(approvalButton);
  open('apps');open('aura');
  void refreshApprovals();
  setInterval(()=>void refreshApprovals(),1500);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refreshApprovals();});
  const tick=()=>{$('desktopClock').textContent=new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});};
  tick();if(typeof setInterval==='function')setInterval(tick,15000);
  addEventListener('resize',()=>{const b=desktop.getBoundingClientRect();for(const w of wins.values()){if(w.max||w.state!=='open')continue;w.el.style.left=Math.max(0,Math.min(w.el.offsetLeft,b.width-w.el.offsetWidth))+'px';w.el.style.top=Math.max(0,Math.min(w.el.offsetTop,b.height-34))+'px';}});
  return {open,visibility,isOpen,dispatch,refreshSharedWorkspaces:()=>{for(const id of ['mission','lab']){const w=wins.get(id);if(w?.state==='open')w.refreshData?.();}},refreshApps:()=>{const w=wins.get('apps');if(w?.state==='open')renderGallery(w.body);}};
}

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
  setBoardWindow(boardWindow);
  const closeStart=()=>$('desktopStart').open=false;
  $('taskBoard').addEventListener('click',()=>boardWindow==='open'?setBoardWindow('minimized'):openBoardWindow());
  $('startGameboard').addEventListener('click',()=>{openBoardWindow();closeStart();});
  const showTerminal=()=>{workLayoutPinned=true;chooseWorkspaceTerminal('tools');setSceneMode('idle');expand('tools');saveWorkspaceLayout();};
  $('taskTerminal').addEventListener('click',showTerminal);
  $('startTerminal').addEventListener('click',()=>{showTerminal();closeStart();});
  $('taskAura').addEventListener('click',()=>{setIde(false);workLayoutPinned=false;setSceneMode('talk');$('input').focus();saveWorkspaceLayout();});
  $('taskIde').addEventListener('click',()=>setIde($('idePane').hidden));
  $('startIde').addEventListener('click',()=>{setIde(true);closeStart();});
  $('startBrowser').addEventListener('click',()=>{openViewer();closeStart();});
  $('startSettings').addEventListener('click',()=>{$('setupBtn').click();closeStart();});
  document.addEventListener('pointerdown',e=>{if(!$('desktopStart').contains(e.target))closeStart();});
  document.addEventListener('keydown',e=>{if(e.key==='Escape')closeStart();});
  document.getElementById('workFocusBtn').addEventListener('click', () => { workLayoutPinned=!workLayoutPinned; try{localStorage.setItem('jaco.stage.layout',workLayoutPinned?'work':'talk');}catch{} if(workLayoutPinned){setSceneMode('idle');}else{setSceneMode('talk');} });
  input.addEventListener('input', operatorActivity);
  talk.addEventListener('click', operatorActivity);
  const initiative=$('proactiveAura');initiative.checked=stored('jaco.stage.initiative',true);
  initiative.addEventListener('change',()=>{store('jaco.stage.initiative',initiative.checked);if(initiative.checked)operatorActivity();});
  setInterval(updateScene, 1000);setInterval(presenceTick,2000);
  addEventListener('jaco:model-changed', () => {
    void header();
    try { $('ideFrame').contentWindow?.dispatchEvent(new Event('jaco:aura:provider-chosen')); } catch { /* detached */ }
  });
  try{initDesktopWorkspaces();}catch(error){console.error('Workspace startup failed',error);note('Workspace preferences could not be loaded.');}
  try{gallery=createGalleryDesktop();}catch(error){console.error('Gallery startup failed',error);note('Gallery unavailable; using existing stage.');}
  if(gallery){
    document.addEventListener('jaco:desktop-settings',event=>{event.preventDefault();gallery.open('settings');});
    document.addEventListener('jaco:desktop-decisions',event=>{event.preventDefault();gallery.open('approvals');});
    if(location.hash==='#models')gallery.open('settings');
  }
  for(const start of [()=>header({init:true}),loadHistory,pollTerminals,pollCalls,connectLive,refreshBoard,()=>initSetup({autoOpen:!gallery}).then(()=>gallery?.refreshApps())]){
    try{Promise.resolve(start()).catch(error=>console.error('Startup:',start.name,error));}catch(error){console.error('Startup:',start.name,error);}
  }
  if(!gallery)$('input').focus();
}
