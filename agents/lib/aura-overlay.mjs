// Aura's window: the operator watches Aura work in her own Chrome window (operator 2026-11-08: "a CDP window where you
// can see Aura steer the mouse and the page; it should glow faint blue like when Claude or Codex borrows the browser,
// with a blue arrow; the user can see and stop it; a small chat window where you can write without the mission
// ending; the user can work in another window meanwhile").
//
// The overlay is drawn by JACO, not by the site: it runs in an isolated world named jaco-aura, which the page's own
// scripts cannot reach, and the binding it reports through exists only in that world. Its buttons act only on the
// operator's real (trusted) clicks, so a page cannot press Stop or post into the chat. Nothing the overlay shows or
// sends is a credential.
export const OVERLAY_WORLD = 'jaco-aura';
export const OVERLAY_BINDING = '__jacoAura';
// Operator-visible preview only; does not synthesize a mouse trajectory or change input authorization.
export const POINTER_GLIDE_MS = 1100;

const WORDS = {
  sv: { refused:'Uppdraget avvisades. Kontrollera inställningarna i JACO.', unknown:'Kvittens saknas. Kontrollera Gameboard. Nästa start kontrollerar bara kvittensen.', previous:'Tidigare uppdrag registrerat. Inget nytt skickat', start:'Ge uppdrag', confirm:'Bekräfta start', steer:'Styr', saved:'Registrerat i Gameboard', blocked:'Kontrollera modellen i Desktop', sending:'Registrerar…', PLANNING:'Planerar', EXECUTING:'Arbetar', BROWSER:'Webbläsare', DESKTOP:'Skrivbord', CHECKING:'Kontrollerar', VERIFIED:'Steg verifierat', UNVERIFIED:'Steg ej verifierat', MULTIPLE:'Flera agenter', READY:'Ingen aktiv koppling', live:'Aktuell bild', missing:'Ingen färsk bild', queued:'Instruktion köad till nästa planering.', failed:'Ingen kvittens. Kontrollera uppdraget i JACO.', changed:'Kopplingen ändrades. Kontrollera målet.', ask:'Fråga Aura utan att styra ett uppdrag', pending:'Stopp begärt.', confirmed:'Stopp bekräftat.', title: 'Aura', working: 'Arbetar i det här fönstret', idle: 'Väntar', placeholder: 'Skriv till Aura, uppdraget fortsätter…', send: 'Skicka', stop: 'Stoppa', sure: 'Ja, stoppa', stopped: 'Uppdraget stoppas.', hide: 'Dölj', show: 'Aura' },
  en: { refused:'Mission declined. Review settings in JACO.', unknown:'Receipt missing. Check Gameboard. Next start only checks the receipt.', previous:'Previous mission registered. Nothing new sent', start:'Give mission', confirm:'Confirm start', steer:'Steer', saved:'Registered in Gameboard', blocked:'Check the model in Desktop', sending:'Registering…', PLANNING:'Planning', EXECUTING:'Working', BROWSER:'Browser', DESKTOP:'Desktop', CHECKING:'Checking', VERIFIED:'Step verified', UNVERIFIED:'Step unverified', MULTIPLE:'Multiple agents', READY:'No live link', live:'Fresh frame', missing:'No fresh frame', queued:'Instruction queued for the next planning step.', failed:'No confirmation. Check the mission in JACO.', changed:'Connection changed. Check the target.', ask:'Ask Aura without steering a mission', pending:'Stop requested.', confirmed:'Stop confirmed.', title: 'Aura', working: 'Working in this window', idle: 'Waiting', placeholder: 'Write to Aura, the mission continues…', send: 'Send', stop: 'Stop', sure: 'Yes, stop', stopped: 'The mission is stopping.', hide: 'Hide', show: 'Aura' },
};

export function overlaySource(language = 'en') {
  const w = WORDS[language === 'sv' ? 'sv' : 'en'];
  return `(() => {
  if (window.__jacoAuraUi || document.querySelector('jaco-aura-overlay')) return;
  const W = ${JSON.stringify(w)};
  const send = message => { try { ${OVERLAY_BINDING}(JSON.stringify(message)); } catch {} };
  const host = document.createElement('jaco-aura-overlay');
  // Not part of the page Aura reads: she must never take her own chat box for a field on the site.
  host.setAttribute('aria-hidden', 'true');
  const root = host.attachShadow({ mode: 'closed' });
  // A constructed stylesheet: a site whose CSP forbids inline <style> (jacocode.com does) would otherwise leave the
  // overlay unstyled at the bottom of the page.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(\`
    :host { all: initial; }
    .edge { position: fixed; inset: 0; pointer-events: none; z-index: 2147483646; border-radius: 9px; opacity: 0; transition: opacity .4s; box-shadow: inset 0 0 0 2px rgba(56,189,248,.55), inset 0 0 22px rgba(56,189,248,.25); }
    .edge.on { opacity: 1; animation: pulse 2.2s ease-in-out infinite; }
    @keyframes pulse { 50% { box-shadow: inset 0 0 0 2px rgba(56,189,248,.95), inset 0 0 36px rgba(56,189,248,.4); } }
    @media (prefers-reduced-motion: reduce) { .edge.on { animation: none; } }
    .cursor { position: fixed; left: 0; top: 0; width: 26px; height: 26px; pointer-events: none; z-index: 2147483647; opacity: 0; transition: transform ${POINTER_GLIDE_MS}ms cubic-bezier(.37,0,.63,1), opacity .3s; filter: drop-shadow(0 0 6px rgba(56,189,248,.95)); }
    .cursor.on { opacity: 1; }
    @media (prefers-reduced-motion: reduce) { .cursor { transition: none; } }
    .ring { position: absolute; left: -9px; top: -9px; width: 18px; height: 18px; border-radius: 50%; border: 2px solid rgba(56,189,248,.9); opacity: 0; }
    .ring.go { animation: ring .6s ease-out; }
    @keyframes ring { from { opacity: 1; transform: scale(.4); } to { opacity: 0; transform: scale(2.2); } }
    .panel { position: fixed; right: 16px; bottom: 16px; width: min(320px, calc(100vw - 34px)); z-index: 2147483647; font: 13px/1.45 system-ui, sans-serif; color: #e5e7eb; background: rgba(10,12,16,.94); border: 1px solid rgba(148,163,184,.35); border-radius: 15px; box-shadow: 0 10px 32px rgba(0,0,0,.36); backdrop-filter: blur(18px); }
    .head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid rgba(148,163,184,.2); }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #64748b; }
    .on .dot { background: #38bdf8; box-shadow: 0 0 8px #38bdf8; }
    .name { font-weight: 600; } .state { color: #94a3b8; font-size: 12px; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .hide { background: none; border: 0; color: #94a3b8; cursor: pointer; font: inherit; }
    .body { padding: 10px 12px; display: grid; gap: 8px; }
    .feed { display:flex; justify-content:space-between; color:#94a3b8; font:11px/1.6 system-ui; gap:4px; }
    .vision.live { color:#5eead4; }
    .target { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    button:disabled { opacity:.45; cursor:default; }
    .log { max-height: 160px; overflow-y: auto; display: grid; gap: 4px; font-size: 12px; }
    .log:empty, .feed:has(.target:empty) { display:none; }
    button:hover:not(:disabled) { filter:brightness(1.16); }
    textarea:focus, button:focus-visible { outline: 2px solid #7dd3fc; outline-offset:1px; }
    textarea::placeholder { color:#9caabe; }
    .log p { overflow-wrap:anywhere; margin: 0; } .log .you { color: #cbd5e1; } .log .aura { color: #7dd3fc; }
    textarea { resize: none; height: 46px; border-radius: 9px; border: 1px solid rgba(148,163,184,.35); background: #0b0f14; color: #e5e7eb; padding: 6px; font: inherit; }
    .row { display: flex; gap: 8px; }
    button.b { flex: 1; border-radius: 9px; border: 1px solid rgba(148,163,184,.4); background: #111827; color: #e5e7eb; padding: 5px 8px; cursor: pointer; font: inherit; }
    button.send { background: #8ce2f9; color:#062334; font-weight:600; border-color: transparent; }
    button.start { flex: 1.6; border-color:#38bdf8; }
    button[hidden] { display:none; }
    button.stop.sure { background: #7f1d1d; border-color: #b91c1c; }
    .small .body { display: none; } .small { width: auto; }\`);
  root.adoptedStyleSheets = [sheet];
  root.innerHTML = \`<div class="edge"></div>
  <div class="cursor"><svg viewBox="0 0 24 24" width="26" height="26"><path d="M3 2l17 9.5-7.4 1.6L9.6 21z" fill="#38bdf8" stroke="#e0f2fe" stroke-width="1.2" stroke-linejoin="round"/></svg><div class="ring"></div></div>
  <div class="panel"><div class="head"><span class="dot"></span><span class="name">\${W.title}</span><span class="state">\${W.idle}</span><button class="hide" type="button">\${W.hide}</button></div>
    <div class="body"><div class="feed"><span class="target"></span><span class="vision"></span></div><div class="log" aria-live="polite"></div><textarea maxlength="2000" placeholder="\${W.placeholder}"></textarea>
      <div class="row"><button class="b send" type="button">\${W.send}</button><button class="b start" type="button" hidden>\${W.start}</button><button class="b stop" type="button" disabled>\${W.stop}</button></div></div></div>\`;
  const $ = s => root.querySelector(s);
  const edge = $('.edge'), cursor = $('.cursor'), ring = $('.ring'), panel = $('.panel'), state = $('.state'), log = $('.log'), text = $('textarea'), stop = $('.stop');
  let idleTimer = null, ringTimer = null, panelTimer = null, sure = false;
  const line = (who, words) => { const p = document.createElement('p'); p.className = who; p.textContent = words; log.append(p); while (log.children.length > 30) log.firstChild.remove(); log.scrollTop = log.scrollHeight; };
  const start = $('.start');
  let draftTarget, confirming, startTimer, registering = false;
  const resetStart = () => { clearTimeout(startTimer); confirming = null; start.textContent = W.start; };
  text.addEventListener('input', () => {
    resetStart();
    if (!text.value.trim()) draftTarget = undefined;
    else if (draftTarget === undefined) draftTarget = target;
  });
  let stopping = null, target = null, expiry, fresh, confirmTimer, phase = null;
  const resetStop = () => { clearTimeout(confirmTimer); sure = false; stop.classList.remove('sure'); stop.textContent = W.stop; };
  const activity = data => {
    clearTimeout(expiry); clearTimeout(fresh);
    if (target && phase !== data.phase && ['VERIFIED','UNVERIFIED'].includes(data.phase) && target === data.missionId) {
      line('aura', W[data.phase] + ' · ' + target.slice(-8));
    }
    if (target !== data.missionId) { resetStop(); resetStart(); if (text.value) line('aura', W.changed); }
    target = data.missionId;
    phase = data.phase;
    state.textContent = W[phase];
    panel.classList.toggle('on', !!target);
    if (target !== stopping) stopping = null;
    stop.disabled = !target || !!stopping;
    $('.send').disabled = !!stopping;
    text.readOnly = registering || !!stopping;
    stop.hidden = !target;
    start.hidden = phase !== 'READY';
    $('.send').textContent = target ? W.steer : W.send;
    text.placeholder = target ? W.placeholder : W.ask;
    $('.target').textContent = target ? 'Hands-off · ' + target.replace(/^mission-/, '').slice(-8) : '';
    $('.target').title = target || '';
    const vision = $('.vision');
    const stale = () => { vision.textContent = target ? 'JACO Witness · ' + W.missing : ''; vision.classList.remove('live'); };
    stale();
    if (target && data.visionMs > 0) {
      vision.textContent = 'JACO Witness · ' + W.live;
      vision.classList.add('live');
      fresh = setTimeout(stale, data.visionMs);
    }
    if (target || phase === 'MULTIPLE') expiry = setTimeout(() => activity({ missionId:null, phase:'READY' }), data.ttl || 6500);
  };
  const working = words => {
    // Keep what she said she is doing while she keeps working; the plain "working" line only when nothing was said.
    const wasOn = edge.classList.contains('on');
    edge.classList.add('on'); panel.classList.add('on'); if (!phase || phase === 'READY') state.textContent = words || (wasOn ? state.textContent : W.working);
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { edge.classList.remove('on'); if (!target) panel.classList.remove('on'); cursor.classList.remove('on'); if (!phase || phase === 'READY') state.textContent = phase ? W.READY : W.idle; }, 20000);
  };
  const submit = () => {
    const t = text.value.trim();
    if (!t || registering || stopping) return;
    if (draftTarget !== undefined && draftTarget !== target) {
      draftTarget = target; line('aura', W.changed); return;
    }
    resetStart(); draftTarget = undefined; text.value = ''; line('you', t);
    send({ type: 'chat', target, text: t.slice(0, 2000) });
  };
  start.addEventListener('click', e => {
    const value = text.value.trim();
    if (!e.isTrusted || !value || phase !== 'READY' || registering) return;
    if (confirming !== value) {
      confirming = value; start.textContent = W.confirm;
      startTimer = setTimeout(resetStart, 6000); return;
    }
    resetStart(); registering = true; text.readOnly = true; start.disabled = true;
    start.textContent = W.sending;
    send({ type:'start', target:null, text:value });
  });
  const admission = (key, id) => {
    registering = false; text.readOnly = false; start.disabled = false; resetStart();
    if (id && key !== 'previous') { line('you', text.value); text.value = ''; draftTarget = undefined; }
    line('aura', W[key] + (id ? ' · ' + id : ''));
  };
  // Only the operator's own clicks and keys count: a page script cannot produce a trusted event.
  $('.send').addEventListener('click', e => { if (e.isTrusted) submit(); });
  text.addEventListener('keydown', e => { if (e.isTrusted && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } e.stopPropagation(); });
  text.addEventListener('keyup', e => e.stopPropagation()); text.addEventListener('keypress', e => e.stopPropagation());
  stop.addEventListener('click', e => {
    if (!e.isTrusted || !target || stopping) return;
    if (!sure) { sure = true; stop.classList.add('sure'); stop.textContent = W.sure; confirmTimer = setTimeout(resetStop, 5000); return; }
    resetStop(); stopping = target;
    text.readOnly = true; stop.disabled = true; $('.send').disabled = true;
    send({ type:'stop', target });
  });
  $('.hide').addEventListener('click', e => { if (!e.isTrusted) return; panel.classList.toggle('small'); e.target.textContent = panel.classList.contains('small') ? W.show : W.hide; });
  const mount = () => { if (!host.isConnected) (document.body || document.documentElement).append(host); };
  mount(); new MutationObserver(mount).observe(document.documentElement, { childList: true, subtree: false });
  window.__jacoAuraUi = {
    point(x, y, click) {
      // A click under the panel goes to the page: the panel steps aside for a moment.
      const r = panel.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) { panel.style.visibility = 'hidden'; clearTimeout(panelTimer); panelTimer = setTimeout(() => { panel.style.visibility = ''; }, ${POINTER_GLIDE_MS + 700}); }
      clearTimeout(ringTimer);
      ring.classList.remove('go');
      const destination = 'translate(' + (x - 3) + 'px,' + (y - 2) + 'px)';
      // No invented path from the top-left corner after navigation or idle.
      if (!cursor.classList.contains('on')) {
        cursor.style.transition = 'none';
        cursor.style.transform = destination;
        void cursor.offsetWidth;
        cursor.style.transition = '';
      } else { cursor.style.transform = destination; }
      cursor.classList.add('on');
      working();
      if (click) {
        ringTimer = setTimeout(() => { if (cursor.classList.contains('on')) ring.classList.add('go'); }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ${POINTER_GLIDE_MS});
      }
    },
    working, line, activity, admission,
    notice(key) {
      if (key === 'stopFailed' && stopping) {
        stopping = null; stop.disabled = !target; $('.send').disabled = false; text.readOnly = registering;
      }
      line('aura', W[key === 'stopFailed' ? 'failed' : key]);
    },
  };
})();`;
}

// Keeps one connection to the tab Aura works in, draws the overlay there, and turns the operator's actions in it into
// runtime calls. Live steering and ordinary questions are separate paths.
export function createAuraOverlay({ CDPSession, runtimeUrl = 'http://127.0.0.1:3000', fetchImpl = fetch, language = () => 'en', missionId = () => null, activity = null, log = () => {} }) {
  let tabId = null, session = null, contextId = null, mainFrame = null, activeUntil = 0;
  const reset = () => { try { session?.close(); } catch {} tabId = null; session = null; contextId = null; mainFrame = null; activeUntil = 0; };
  const runtime = (path, body) => fetchImpl(runtimeUrl + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(120000) }).then(r => r.ok === false ? { success:false, declined:[400,401,403,409,413,422].includes(r.status) } : r.json()).catch(error => ({ success: false, error: String(error?.message || error) }));
  async function evaluateUi(expression) {
    if (!session || !contextId) return;
    try { await session.send('Runtime.evaluate', { expression, contextId }, 3000); } catch { /* the page is navigating; the next action redraws it */ }
  }
  const currentId = () => activity ? activity().missionId : missionId();
  const refresh = () => activity && evaluateUi(`window.__jacoAuraUi?.activity(${JSON.stringify(activity())})`);
  let registering = false, pending = null;
  async function reconcile() {
    try {
      const response = await fetchImpl(runtimeUrl + '/api/aura/workbench/goal-receipt/' + pending, {
        cache: 'no-store', signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) return null;
      const { receipt } = await response.json();
      if (receipt?.requestId === pending && receipt.execution === 'NOT_VERIFIED'
          && typeof receipt.goalId === 'string' && receipt.goalId.trim()
          && ['nova','seer'].includes(receipt.engine) && typeof receipt.blocked === 'boolean') return receipt;
    } catch { /* a missing receipt never authorizes a retry */ }
    return null;
  }
  async function onMessage(raw) {
    let message; try { message = JSON.parse(raw); } catch { return; }
    const id = currentId(), origin = session, context = contextId;
    const here = () => session === origin && contextId === context;
    const notice = key => here() && evaluateUi(`window.__jacoAuraUi?.notice(${JSON.stringify(key)})`);
    if (message?.type === 'start' && activity) {
      const admit = (key, goalId = '') => here() && evaluateUi(`window.__jacoAuraUi?.admission(${JSON.stringify(key)},${JSON.stringify(goalId)})`);
      if (registering) return admit('changed');
      if (message.target !== null || activity().phase !== 'READY') return admit('changed');
      const goal = typeof message.text === 'string' && message.text.trim();
      if (!goal || goal.length > 2000) return admit('failed');
      registering = true;
      try {
        if (pending) {
          const receipt = await reconcile();
          if (!receipt) return admit('unknown');
          pending = null;
          return admit('previous', receipt.goalId);
        }
        const requestId = crypto.randomUUID();
        pending = requestId;
        const result = await runtime('/api/aura/workbench/start-goal', { goal, requestId, receiptRecovery:true });
        if (result?.declined) { pending = null; return admit('refused'); }
        const goalId = result?.goal?.id || result?.mission?.id;
        if (result?.success !== true || typeof goalId !== 'string' || !goalId.trim()
          || (result.goalId && result.goalId !== goalId) || (result.requestId && result.requestId !== requestId)) {
          const receipt = await reconcile();
          if (!receipt) return admit('unknown');
          pending = null;
          return admit(receipt.blocked ? 'blocked' : 'saved', receipt.goalId);
        }
        pending = null;
        return admit(result.modelBlocker || result.harnessModel?.blocked ? 'blocked' : 'saved', goalId);
      } finally { registering = false; }
    }
    if (activity && message?.target !== id) return notice('changed');
    if (message.type === 'stop') {
      if (!id) return notice('changed');
      const result = await runtime(`/api/aura/workbench/missions/${encodeURIComponent(id)}/cancel`, { reason: "Stopped from Aura's window" });
      if (currentId() && currentId() !== id) return notice('changed');
      return notice(result?.success === true ? (result.missions?.some(m => m.id === id && m.status === 'CANCELLED') ? 'confirmed' : 'pending') : 'stopFailed');
    }
    if (message.type !== 'chat' || typeof message.text !== 'string' || !message.text.trim()) return;
    const text = message.text.trim().slice(0, 2000);
    const at = new Date().toISOString();
    await runtime('/api/aura/chat/session/messages', { id: crypto.randomUUID(), role: 'user', content: text, meta: 'From Aura\'s window', at });
    if (id) {
      if (!here() || currentId() !== id) return notice('changed');
      const result = await runtime(`/api/aura/workbench/missions/${encodeURIComponent(id)}/steer`, { instruction: text, requestId: crypto.randomUUID() });
      if (!result?.success || (activity && (result.missionId !== id || !result.queuedForNextPlanningBoundary))) return notice('failed');
      if (activity) return notice(currentId() === id ? 'queued' : 'changed');
    }
    const answer = await runtime('/api/aura/chat', { message: text, interactionMode: 'question', connectedSession: { id: crypto.randomUUID(), source: 'Aura window' }, messagesHistory: [] });
    const reply = String(answer?.reply || answer?.text || '').trim();
    if (!reply) return notice('failed');
    if (reply) {
      await runtime('/api/aura/chat/session/messages', { id: crypto.randomUUID(), role: 'assistant', content: reply, meta: 'Answered in Aura\'s window', at: new Date().toISOString() });
      if (here()) await evaluateUi(`window.__jacoAuraUi && window.__jacoAuraUi.line('aura', ${JSON.stringify(reply.slice(0, 1200))})`);
    }
  }
  async function attach(tab) {
    if (!tab?.webSocketDebuggerUrl) return;
    if (session && tabId === tab.id) return;
    reset();
    const next = new CDPSession(tab.webSocketDebuggerUrl);
    await next.ready();
    session = next; tabId = tab.id;
    next.ws.addEventListener?.('close', () => { if (session === next) reset(); });
    next.on('Runtime.executionContextCreated', ({ context }) => {
      if (session !== next) return;
      if (context?.name === OVERLAY_WORLD && (!mainFrame || context.auxData?.frameId === mainFrame)) {
        contextId = context.id;
        // Navigation creates a new isolated world: restore the active blue edge,
        // never a guessed pointer position. Only real input coordinates move it.
        if (Date.now() < activeUntil) evaluateUi('window.__jacoAuraUi && window.__jacoAuraUi.working()');
      }
    });
    next.on('Runtime.executionContextsCleared', () => { if (session === next) contextId = null; });
    next.on('Page.frameNavigated', ({frame}) => { if (session === next && frame && !frame.parentId) mainFrame = frame.id; });
    next.on('Runtime.bindingCalled', ({ name, payload, executionContextId }) => {
      if (session === next && name === OVERLAY_BINDING && executionContextId === contextId) onMessage(payload).catch(error => log('overlay', String(error?.message || error)));
    });
    try {
      mainFrame = (await next.send('Page.getFrameTree')).frameTree?.frame?.id || null;
      next.on('Page.loadEventFired', () => {
        if (session === next) refresh();
        if (session === next && Date.now() < activeUntil)
          evaluateUi('window.__jacoAuraUi && window.__jacoAuraUi.working()');
      });
      await next.send('Page.enable');
      await next.send('Runtime.enable');
      await next.send('Runtime.addBinding', { name: OVERLAY_BINDING, executionContextName: OVERLAY_WORLD });
      await next.send('Page.addScriptToEvaluateOnNewDocument', { source: overlaySource(language()), worldName: OVERLAY_WORLD, runImmediately: true });
      // runImmediately draws it in the open page too; only an older Chrome needs the world made by hand.
      await new Promise(r => setTimeout(r, 300));
      if (!contextId && mainFrame) {
        const world = await next.send('Page.createIsolatedWorld', { frameId: mainFrame, worldName: OVERLAY_WORLD });
        contextId = world.executionContextId;
        await next.send('Runtime.evaluate', { expression: overlaySource(language()), contextId });
      }
      // The world can exist without the script having run in it (live: the binding and world came up, the
      // element did not). The script is idempotent, so running it once more in Aura's world is always safe.
      if (contextId) await next.send('Runtime.evaluate', { expression: overlaySource(language()), contextId }).catch(() => {});
      await refresh();
    } catch (error) { log('overlay', String(error?.message || error)); }
  }
  return {
    attach, refresh,
    point: (x, y, click = false) => {
      if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) return;
      activeUntil = Date.now() + 20000;
      return evaluateUi(`window.__jacoAuraUi && window.__jacoAuraUi.point(${Number(x)}, ${Number(y)}, ${click ? 'true' : 'false'})`);
    },
    working: words => {
      activeUntil = Date.now() + 20000;
      return evaluateUi(`window.__jacoAuraUi && window.__jacoAuraUi.working(${JSON.stringify(String(words || '').slice(0, 120))})`);
    },
    close: reset,
  };
}
