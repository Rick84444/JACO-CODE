import { screenViewTargetMatches, screenViewTargetOf } from './screenViewGrants.mjs';
// Eyes and hands for any connected assistant. see() returns numbered elements of one window as text, and an image
// when the operator allows it, so a model without vision works too. act() uses a number from that view.
// Every action goes through the existing verified desktop executor: grant, two fresh observations, one writer, readback.
import crypto from 'node:crypto';
import { createScreenTurn } from './screenTurn.mjs';
import { windowImage } from './screenImage.mjs';
import { isCardText, isPaymentNode, isPaymentWindow, isSecretField, isClickable, isSecretNode, looksLikeCode } from '../desktop/desktopSecrets.mjs';

export const ACTIONS = Object.freeze({ click: 'invoke', type: 'set_value', toggle: 'toggle', select: 'select', expand: 'expand', collapse: 'collapse', scroll_down: 'scroll', scroll_up: 'scroll' });
const taskOf = type => type === 'invoke' ? 'desktop-invoke' : 'desktop-action';
const VIEW_MS = 3 * 60_000, MAX_VIEWS = 40, MAX_ELEMENTS = 120, MAX_NODES = 2000;
const refuse = (code, status = 409, extra = {}) => Object.assign(new Error(code), { status, ...extra });
const text = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const processKey = value => text(value, 120).toLowerCase().replace(/\.exe$/, '');
// An unsaved marker in the title is not another document.
const titleKey = value => text(value, 300).replace(/^[*●•\s]+|[*●•\s]+$/gu, '');
const list = value => Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
// The private reviewer proof is restricted to this deliberately named disposable window.
const proofWindow = w => processKey(w?.processName) === 'notepad' && /^JACO-HARNESS-SCREEN-TEST\.txt(?: - (?:Notepad|Anteckningar(?:\+\+)?))?$/i.test(titleKey(w?.name));

function nodesOf(root) {
  const found = [], pending = root && typeof root === 'object' ? [root] : [];
  while (pending.length && found.length < MAX_NODES) {
    const node = pending.pop();
    if (!node || typeof node !== 'object') continue;
    found.push(node);
    pending.push(...list(node.children).slice(0, 500).reverse());
  }
  return found;
}
const selectorOf = node => Object.fromEntries(['automationId', 'name', 'controlType', 'className']
  .map(key => [key, typeof node[key] === 'string' ? node[key].trim() : '']).filter(([, value]) => value));
const keyOf = selector => JSON.stringify([selector.automationId || '', (selector.name || '').toLowerCase(), selector.controlType || '', selector.className || '']);

// Deep in the tree the bridge's JSON holds several patterns as one space-separated string.
const patternsOf = node => [].concat(node.patterns ?? []).flatMap(value => String(value).split(/[\s,]+/)).filter(Boolean);

function actionsOf(node, grant) {
  const patterns = patternsOf(node), has = name => patterns.includes(name);
  const out = [];
  if ((has('Invoke') || has('SelectionItem') || has('Toggle')) && grant.allow_invoke) out.push('click');
  if (has('Value') && grant.allow_value_set) out.push('type');
  if (has('Toggle') && grant.allow_toggle) out.push('toggle');
  if (has('SelectionItem') && grant.allow_select) out.push('select');
  if (has('ExpandCollapse') && grant.allow_expand !== false) out.push('expand', 'collapse');
  if (has('Scroll') && grant.allow_scroll) out.push('scroll_down', 'scroll_up');
  return out;
}

const leftToUser = (node, paymentWindow) => isSecretNode(node) ? 'SECRET_FIELD' : isPaymentNode(node, paymentWindow) ? 'PAYMENT_NEEDS_OPERATOR' : null;
// The field's content as the bridge reported it, compared again before new text replaces it.
const contentOf = node => ({ value: String(node.value ?? ''), ...(node.valueLength === undefined ? {} : { valueLength: node.valueLength }) });

const CONTEXT = new Set(['Text', 'Group', 'DataItem', 'ListItem', 'TreeItem', 'Image', 'Header', 'Pane']);
const DIALOG_NODES = 60;
// Clocks, counters and progress change by themselves and do not make it another question.
const steady = value => text(value, 300).replace(/\d{1,2}[:.]\d{2}([:.]\d{2})?(\s?[ap]m)?/gi, '~').replace(/\d+([.,]\d+)?\s?%/g, '~')
  .replace(/\d+\s?(ms|s|sec\w*|sek\w*|min\w*|h|hours?|tim\w*|days?|dag\w*)\b/gi, '~');
/**
 * What stands around a control: the same "Yes" under another question is another button. A dialog counts as a whole;
 * in a big window only what is close does. Kept as a hash, since a view can hold many.
 * @returns {(node:any)=>string}
 */
function contextReader(root) {
  const parents = new Map(), hashes = new Map();
  for (const node of nodesOf(root)) for (const child of list(node.children)) if (child && typeof child === 'object') parents.set(child, node);
  return node => {
    let scope = parents.get(node) || root;
    while (parents.has(scope) && nodesOf(parents.get(scope)).length <= DIALOG_NODES) scope = parents.get(scope);
    if (!hashes.has(scope)) {
      const above = []; for (let at = scope; at && at !== root; at = parents.get(at)) above.push(steady(at.name));
      const around = nodesOf(scope).filter(item => item !== scope && !item.offscreen).map(item => CONTEXT.has(item.controlType) ? steady(item.name) : item.readOnly === true ? steady(`${item.name || ''} ${item.value || ''}`) : '');
      hashes.set(scope, crypto.createHash('sha256').update(JSON.stringify([above, around.filter(Boolean)])).digest('hex'));
    }
    return hashes.get(scope);
  };
}
/** In a window that announces a secret, such as "Recovery codes", every text that looks like a code is hidden. */
function shownSecrets(root) {
  const nodes = nodesOf(root).slice(1);
  return new Set(nodes.some(node => !node.offscreen && isSecretField(node)) ? nodes.filter(node => !isClickable(node) && (looksLikeCode(node.name) || looksLikeCode(node.value))) : []);
}
// "API key: abc" keeps its name and loses its content.
const withoutSecret = (node, label) => isClickable(node) ? label : label.replace(/([:=]).*$/, '$1 [hidden]');

/** Numbered elements for a model, and the private selector behind each number. */
export function describeElements(root, grant, { windowRect = null, title = '' } = {}) {
  const paymentWindow = isPaymentWindow(title, nodesOf(root)), hidden = shownSecrets(root), contextOf = contextReader(root);
  const visible = nodesOf(root).slice(1).filter(node => !node.offscreen);
  // The executor refuses an ambiguous target, so an element that is not unique is listed without actions.
  const seen = new Map();
  for (const node of visible) if (node.enabled !== false) { const key = keyOf(selectorOf(node)); seen.set(key, (seen.get(key) || 0) + 1); }
  const rows = visible.map(node => {
    const selector = selectorOf(node), plain = text(node.name, 120) || text(node.automationId, 80);
    const user = hidden.has(node) ? 'SECRET_FIELD' : leftToUser(node, paymentWindow), secret = user === 'SECRET_FIELD', label = hidden.has(node) ? '[hidden]' : secret ? withoutSecret(node, plain) : plain;
    const unique = Boolean(selector.name || selector.automationId) && seen.get(keyOf(selector)) === 1;
    const can = node.enabled === false || user || !unique ? [] : actionsOf(node, grant);
    const why = user ? user : node.enabled === false ? 'DISABLED' : !unique && patternsOf(node).length ? 'NOT_UNIQUE' : null;
    return { selector, can, content: contentOf(node), context: can.length ? contextOf(node) : '', row: { type: text(node.controlType, 40), label, ...(secret || !text(node.value, 200) ? {} : { value: text(node.value, 200) }),
      ...(node.toggleState ? { state: text(String(node.toggleState), 20) } : {}), can, ...(why ? { blocked: why } : {}),
      ...(windowRect && [node.rect?.x, node.rect?.y, node.rect?.width, node.rect?.height].every(Number.isFinite) ? { at: [node.rect.x - windowRect.x, node.rect.y - windowRect.y, node.rect.width, node.rect.height] } : {}) } };
  }).filter(entry => entry.row.label || entry.row.value || entry.can.length);
  // Elements that can be used come first when the window has more than fits.
  const kept = rows.length <= MAX_ELEMENTS ? rows : [...rows.filter(r => r.can.length), ...rows.filter(r => !r.can.length)].slice(0, MAX_ELEMENTS);
  return { elements: kept.map((entry, i) => ({ n: i + 1, ...entry.row })), targets: kept.map(entry => ({ selector: entry.selector, can: entry.can, content: entry.content, context: entry.context, blocked: entry.row.blocked || null })), omitted: rows.length - kept.length };
}

/**
 * @param {{observe:(hwnd?:number)=>Promise<any>, listWindows:()=>Promise<any>, execute:(action:any)=>Promise<any>, grant:()=>any,
 *   frame:()=>any, imagesAllowed:()=>boolean, taskEnabled:(task:string)=>boolean, askForControl?:((label:string)=>any)|null, blockedProcesses?:string[], blockedTitle?:RegExp|null, frameWaitMs?:number, now?:()=>number, turn?:any, activeViewGrants?:any}} deps
 *   listWindows must read the windows now, never from a cache. taskEnabled: the operator's switches in Capabilities.
 */
export function createScreenSession({ observe, listWindows, execute, grant, frame, imagesAllowed, taskEnabled, askForControl = null, blockedProcesses = [], blockedTitle = null, frameWaitMs = 4000, now = Date.now, turn = createScreenTurn({ now }), activeViewGrants = null }) {
  if (typeof taskEnabled !== 'function') throw new TypeError('taskEnabled is required');
  const views = new Map();
  const activeGrant = () => { const g = grant(); return g?.enabled && Date.parse(g.expires_at) > now() ? g : null; };
  const allowed = (g, name) => Boolean(g) && list(g.allowed_processes).some(item => processKey(item) === processKey(name));
  const blocked = new Set(blockedProcesses.map(processKey));

  const closed = w => blocked.has(processKey(w?.processName)) || Boolean(blockedTitle?.test(String(w?.name || '')));
  // What may be done with this grant and the operator's switches together.
  const capabilities = g => ({ ...g, allow_invoke: g.allow_invoke && taskEnabled('desktop-invoke'),
    ...(taskEnabled('desktop-action') ? {} : { allow_value_set: false, allow_toggle: false, allow_select: false, allow_scroll: false, allow_expand: false }) });

  const windowsNow = async () => {
    const response = await listWindows();
    if (!response?.ok) return null;
    const windows = list(response.data?.windows);
    return { windows, stack: Array.isArray(response.data?.stack) ? response.data.stack.filter(Boolean) : null, credentials: windows.some(closed) || list(response.data?.interruptions).some(item => item?.kind === 'credential-prompt') };
  };
  const observeNow = async hwnd => {
    const observed = await observe(hwnd);
    if (observed?.blocked) throw refuse('SCREEN_CREDENTIAL_WINDOW', 403);
    if (!observed?.root || !Number.isSafeInteger(observed.window?.hwnd)) throw refuse('SCREEN_WINDOW_NOT_FOUND', 404);
    return observed;
  };
  const overlap = (a, b) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 16 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 16;
  // The stack is ordered from the top. A picture shows pixels, so anything above the window would be in it.
  const covered = (stack, hwnd) => { const at = stack.findIndex(w => w.hwnd === hwnd); return at < 0 || !stack[at].rect || stack.slice(0, at).some(w => !w.rect || overlap(w.rect, stack[at].rect)); };
  const whyNoPicture = (observed, open) => !open?.stack ? 'WINDOWS_NOT_READABLE' : open.credentials ? 'CREDENTIAL_WINDOW_OPEN'
    : observed.passwordPresent === true || showsSecret(observed) ? 'SECRET_FIELD_IN_WINDOW' : observed.truncated === true ? 'WINDOW_NOT_FULLY_READ'
      : covered(open.stack, observed.window.hwnd) ? 'WINDOW_COVERED' : null;
  const showsSecret = observed => nodesOf(observed.root).some(node => !node.offscreen && isSecretField(node));
  const sameView = (a, b) => a.hwnd === b.hwnd && a.processId === b.processId && a.name === b.name && JSON.stringify(a.rect) === JSON.stringify(b.rect);

  // A frame whose capture began after this moment: the first new one may have been under way already, so the next is used.
  async function newFrame() {
    const from = Date.now();
    let first = null, live = null;
    do {
      live = frame();
      if (live?.state === 'OK' && Date.parse(live.at) >= from) {
        if (first && live.sessionId === first.sessionId && live.seq > first.seq) return { live };
        if (!first || live.sessionId !== first.sessionId) first = live;
      } else if (live?.state !== 'OK' && live?.state !== 'STALE') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() - from < frameWaitMs);
    return { reason: live?.state === 'OK' ? 'WITNESS_FRAME_NOT_NEW' : live?.error || 'WITNESS_STREAM_MISSING' };
  }

  // The picture is taken between two looks at the desktop. Both must be free from password managers, sign-in prompts and
  // secret fields, and show the same window in the same place. Otherwise the elements are given without a picture.
  async function lookWithImage(hwnd, check = () => {}) {
    const [before, openBefore] = await Promise.all([observeNow(hwnd), windowsNow()]);
    check(before.window);
    const without = reason => ({ observed: before, open: openBefore, reason });
    const first = whyNoPicture(before, openBefore);
    if (first) return without(first);
    const { live, reason } = await newFrame();
    if (!live) return without(reason);
    const [observed, open] = await Promise.all([observeNow(before.window.hwnd), windowsNow()]);
    check(observed.window);
    const why = whyNoPicture(observed, open) || (!sameView(before.window, observed.window) ? 'WINDOW_CHANGED_DURING_PICTURE' : null);
    if (why) return { observed, open, reason: why };
    let picture = null;
    try { picture = windowImage(live, observed.window.rect); } catch { return { observed, open, reason: 'WITNESS_FRAME_UNREADABLE' }; }
    return picture ? { observed, open, image: { data: picture.png.toString('base64'), mimeType: 'image/png', width: picture.width, height: picture.height, scale: picture.scale, at: live.at, frame: live.seq } } : { observed, open, reason: 'WINDOW_NOT_IN_FRAME' };
  }

  async function look({ holder, hwnd, image = true, authorize = () => {}, proof = false, activeView = null }) {
    authorize();
    if(activeView&&activeView.image!==image)throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
    if (!taskEnabled('desktop-observe')) throw refuse('SCREEN_TURNED_OFF_BY_OPERATOR', 403);
    const off = !image ? null : !imagesAllowed() ? 'SCREEN_IMAGES_NOT_ALLOWED' : !taskEnabled('screenshot') ? 'SCREEN_IMAGES_TURNED_OFF' : null;
    const check = proof ? w => {
      authorize();
      if (!proofWindow(w) || w.hwnd !== hwnd || !allowed(activeGrant(), w.processName)) throw refuse('SCREEN_PROOF_WINDOW_NOT_GRANTED', 403);
    } : activeView ? w => {
      authorize();
      const grant = activeViewGrants.authorize(activeView);
      if (!screenViewTargetMatches(grant.target,w,{allowNavigation:grant.allowNavigation}) || closed(w) || !allowed(activeGrant(),w.processName)) throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
    } : () => {};
    const { observed, open, ...picture } = image && !off ? await lookWithImage(hwnd, check)
      : await Promise.all([observeNow(hwnd), windowsNow()]).then(([observed, open]) => ({ observed, open, reason: off }));
    // The user may turn observation or images off while we await a fresh frame.
    // Consent is checked again after the last asynchronous boundary before delivery.
    authorize();
    check(observed.window);
    // The chosen window can become a credential/payment page after approval.
    // A selected scope then withholds the entire view, not only its picture.
    if(activeView&&(!open||open.credentials||observed.passwordPresent===true||showsSecret(observed)||
      observed.truncated===true||isPaymentWindow(observed.window.name,nodesOf(observed.root))))throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
    if (!taskEnabled('desktop-observe')) throw refuse('SCREEN_TURNED_OFF_BY_OPERATOR', 403);
    if (picture.image && (!imagesAllowed() || !taskEnabled('screenshot'))) {
      delete picture.image;
      picture.reason = !imagesAllowed() ? 'SCREEN_IMAGES_NOT_ALLOWED' : 'SCREEN_IMAGES_TURNED_OFF';
    }
    const g = activeGrant(), can = allowed(g, observed.window.processName);
    const scopedGrant = activeView ? activeViewGrants.authorize(activeView) : null, scopedTarget=scopedGrant?.target;
    const taskScope=Boolean(scopedGrant?.actions.length);
    const taskCan=taskScope&&scopedGrant.remaining>0;
    const { elements, targets, omitted } = describeElements(observed.root, can && !proof && (!activeView||taskCan) ? capabilities(g) : { allow_expand: false }, { windowRect: observed.window.rect, title: observed.window.name });
    if(taskScope)for(const e of [...elements,...targets])e.can=e.can.filter(a=>taskCan&&scopedGrant.actions.includes(a));
    const viewId = `view-${crypto.randomUUID().slice(0, 12)}`;
    views.set(viewId, { holder, at: now(), hwnd: observed.window.hwnd, processId: observed.window.processId, process: processKey(observed.window.processName), title: titleKey(observed.window.name), targets, proof, activeViewReadOnly: Boolean(activeView)&&!taskScope, selectedScopeId:activeView?.id||null, selectedWindow:taskScope?screenViewTargetOf(observed.window):null });
    while (views.size > MAX_VIEWS) views.delete(views.keys().next().value);
    return {
      viewId, at: new Date(now()).toISOString(),
      window: { hwnd: observed.window.hwnd, title: text(observed.window.name, 200), process: text(observed.window.processName, 80) },
      control: proof ? 'TEST_READ_ONLY' : activeView ? taskScope?'ACTIVE_VIEW_TASK':'ACTIVE_VIEW_READ_ONLY' : !g ? 'NOT_GRANTED' : can ? 'GRANTED' : 'PROGRAM_NOT_GRANTED',
      ...(proof ? { scope: 'SYNTHETIC_SCREEN_TEST' } : activeView ? { scope:taskScope?'EXPLICIT_ACTIVE_TASK':'EXPLICIT_ACTIVE_VIEW',...(taskScope?{remainingActions:scopedGrant.remaining}:{}) } : {}),
      elements, omitted,
      windows: (scopedTarget ? [observed.window] : open?.windows || []).filter(w => !closed(w) && (!proof || (w.hwnd === hwnd && proofWindow(w))) && (!scopedTarget || screenViewTargetMatches(scopedTarget,w,{allowNavigation:scopedGrant.allowNavigation}))).slice(0, 25).map(w => ({ hwnd: w.hwnd, title: text(w.name, 120), process: text(w.processName, 60) })),
      turn: turn.status(holder), ...(picture.reason ? { imageUnavailable: picture.reason } : {}), ...(picture.image ? { image: picture.image } : {}),
    };
  }

  // The number was given to a model some time ago. The same element must still be there, in the same window.
  async function recheck(view, target, type, scopedCheck=null) {
    const current = await observeNow(view.hwnd), w = current.window;
    if(scopedCheck)await scopedCheck(current);
    if (w.hwnd !== view.hwnd || w.processId !== view.processId || processKey(w.processName) !== view.process || titleKey(w.name) !== view.title) throw refuse('SCREEN_CHANGED');
    const same = nodesOf(current.root).slice(1).filter(node => !node.offscreen && node.enabled !== false && keyOf(selectorOf(node)) === keyOf(target.selector));
    if (same.length !== 1 || leftToUser(same[0], isPaymentWindow(w.name, nodesOf(current.root)))) throw refuse('SCREEN_CHANGED');
    if (type !== 'scroll' && contextReader(current.root)(same[0]) !== target.context) throw refuse('SCREEN_CHANGED');
    if (type === 'set_value' && JSON.stringify(contentOf(same[0])) !== JSON.stringify(target.content)) throw refuse('SCREEN_CHANGED');
    // Exactly what was just seen: the executor and the bridge check it again, the bridge in the same moment as it acts.
    return { expected: { title: String(w.name ?? ''), processId: w.processId, ...(scopedCheck?{windowIncarnation:screenViewTargetOf(w)}:{}), ...(type === 'set_value' ? target.content : {}) }, node: same[0] };
  }

  // Internal owner-selection checks; never return contents, pixels, or an actionable view.
  function selectionAccess(authorize,image){
    if(typeof authorize!=='function'||typeof image!=='boolean')throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
    authorize();
    if(!taskEnabled('desktop-observe')||!activeGrant()||(image&&(!taskEnabled('screenshot')||!imagesAllowed())))throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
  }
  async function inspectSelection(hwnd,authorize,image,target=null){
    selectionAccess(authorize,image);
    const [observed,open]=await Promise.all([observeNow(hwnd),windowsNow()]);
    selectionAccess(authorize,image);
    const w=observed.window;
    if(!open||open.credentials||closed(w)||!allowed(activeGrant(),w.processName)||observed.passwordPresent===true||showsSecret(observed)||
      observed.truncated===true||isPaymentWindow(w.name,nodesOf(observed.root)))throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
    if(w.hwnd!==hwnd||open.windows.filter(item=>item.hwnd===w.hwnd&&item.processId===w.processId&&processKey(item.processName)===processKey(w.processName)&&titleKey(item.name)===titleKey(w.name)).length!==1)
      throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
    const current=screenViewTargetOf(w);
    if(target&&!screenViewTargetMatches(target,w))throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
    // Keep only incarnation identity. Never export the UIA tree or credentials.
    return Object.freeze({hwnd:current.hwnd,processId:current.processId,processName:current.process,name:current.title,
      processBirth:current.processBirth,windowRuntimeId:current.windowRuntimeId,className:current.className,rect:current.rect});
  }
  return {
    /** Keep the exact originating local admission for the lifetime of an owner-selected scope. */
    bindActiveViewAdmission({authorize,image=false} = {}){
      selectionAccess(authorize,image);
      const fingerprint=g=>JSON.stringify([g?.expires_at,[...(g?.allowed_processes||[])].sort()]);
      const initial=fingerprint(activeGrant());
      return ()=>{
        selectionAccess(authorize,image);
        if(fingerprint(activeGrant())!==initial)throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
      };
    },
    /** Server-only owner candidate metadata; no route exposes this to a model. */
    async activeViewCandidates({authorize,image=false} = {}){
      selectionAccess(authorize,image);
      const open=await windowsNow();
      selectionAccess(authorize,image);
      if(!open||open.credentials)throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
      const eligible=open.windows.filter(w=>!closed(w)&&allowed(activeGrant(),w.processName)&&Number.isSafeInteger(w.hwnd)&&w.hwnd>0);
      const candidates=[], seen=new Set();
      for(const w of eligible.slice(0,12)){
        selectionAccess(authorize,image);
        if(seen.has(w.hwnd))continue;seen.add(w.hwnd);
        try{candidates.push(await inspectSelection(w.hwnd,authorize,image));}
        catch(error){selectionAccess(authorize,image);if(!['SCREEN_ACTIVE_VIEW_NOT_GRANTED','SCREEN_WINDOW_NOT_FOUND','SCREEN_CREDENTIAL_WINDOW'].includes(error?.message))throw error;}
        if(candidates.length>=8)break;
      }
      selectionAccess(authorize,image);
      return candidates;
    },
    /** Fresh exact identity required after trusted owner selection; no scope is minted here. */
    async verifyActiveViewCandidate({selectedWindow,authorize,image=false} = {}){
      const target=screenViewTargetOf(selectedWindow);
      return inspectSelection(target.hwnd,authorize,image,target);
    },
    /** Internal seam only: no endpoint or tool has this method. The approved target is not caller-selected. */
    async seeActiveView({ holder, device, grantId, image = false, authorize } = {}) {
      if (typeof authorize !== 'function') throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
      authorize();
      if (!activeViewGrants) throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
      const activeView = {id:grantId,holder,device,image};
      const grant = activeViewGrants.authorize(activeView);
      if (!allowed(activeGrant(),grant.target.process)) throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
      return look({holder,hwnd:grant.target.hwnd,image,authorize,activeView});
    },
    async see({ holder = 'local', hwnd, image = true, authorize = () => {}, proof = false } = {}) {
      if (proof === true) {
        authorize();
        if (hwnd !== undefined || image !== true || !taskEnabled('desktop-observe') || !taskEnabled('screenshot') || !imagesAllowed() || !allowed(activeGrant(), 'notepad')) throw refuse('SCREEN_PROOF_NOT_GRANTED', 403);
        const open = await windowsNow();
        const matches = (open?.windows || []).filter(w => !closed(w) && proofWindow(w) && Number.isSafeInteger(w.hwnd) && w.hwnd > 0);
        if (matches.length !== 1) throw refuse('SCREEN_PROOF_WINDOW_REQUIRED', 409);
        return look({ holder, hwnd: matches[0].hwnd, image: true, authorize, proof: true });
      }
      if (hwnd !== undefined && (!Number.isSafeInteger(hwnd) || hwnd <= 0)) throw refuse('SCREEN_WINDOW_INVALID', 400);
      return look({ holder, hwnd, image, authorize });
    },
    async act({ holder = 'local', label = 'An assistant', viewId, element, action, text: typed, image = true, done = false, authorize = () => {}, activeTask=null } = {}) {
      authorize();
      const type = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
      if (!type) throw refuse('SCREEN_ACTION_NOT_SUPPORTED', 400);
      if (action === 'type' && (typeof typed !== 'string' || !typed || typed.length > 2000)) throw refuse('SCREEN_TEXT_REQUIRED', 400);
      if (action === 'type' && isCardText(typed)) throw refuse('SCREEN_SECRET_FIELD', 403);
      if (!taskEnabled(taskOf(type))) throw refuse('SCREEN_TURNED_OFF_BY_OPERATOR', 403);
      const view = views.get(viewId);
      if (!view || view.holder !== holder) throw refuse('SCREEN_VIEW_UNKNOWN');
      if (view.proof) throw refuse('SCREEN_PROOF_READ_ONLY', 403);
      if (view.activeViewReadOnly) throw refuse('SCREEN_ACTIVE_VIEW_READ_ONLY', 403);
      if(view.selectedScopeId!==null){
        if(!activeTask||activeTask.id!==view.selectedScopeId||activeTask.holder!==holder||activeTask.image!==image||!activeViewGrants)throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
        activeViewGrants.authorize({...activeTask,action});
      }else if(activeTask)throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
      if (now() - view.at > VIEW_MS) throw refuse('SCREEN_VIEW_EXPIRED');
      const target = Number.isSafeInteger(element) ? view.targets[element - 1] : null;
      if (!target) throw refuse('SCREEN_ELEMENT_UNKNOWN', 400);
      const g = activeGrant();
      if (!g) throw refuse('SCREEN_CONTROL_NOT_GRANTED', 403, askForControl ? { request: askForControl(label) } : {});
      if (!allowed(g, view.process)) throw refuse('SCREEN_PROGRAM_NOT_GRANTED', 403);
      if (target.blocked === 'PAYMENT_NEEDS_OPERATOR') throw refuse('PAYMENT_NEEDS_OPERATOR', 403);
      if (target.blocked === 'SECRET_FIELD') throw refuse('SCREEN_SECRET_FIELD', 403);
      if (!target.can.includes(action)) throw refuse('SCREEN_ACTION_NOT_AVAILABLE');
      const claimed = turn.claim(holder, label);
      if (!claimed.ok) throw refuse('SCREEN_TAKEN', 409, { turn: claimed });
      let receipt;
      try {
        const { expected, node } = await recheck(view, target, type, activeTask?async current=>{
          const open=await windowsNow();
          authorize();const selected=activeViewGrants.authorize({...activeTask,action});
          if(!view.selectedWindow||!screenViewTargetMatches(view.selectedWindow,current.window)||!screenViewTargetMatches(selected.target,current.window,{allowNavigation:selected.allowNavigation})||
            !open||open.credentials||current.passwordPresent===true||showsSecret(current)||current.truncated===true||isPaymentWindow(current.window.name,nodesOf(current.root)))throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
        }:null);
        authorize();
        // Observation is asynchronous; an expired, revoked or reduced grant cannot authorize a later action.
        const freshGrant = activeGrant();
        if (!freshGrant) throw refuse('SCREEN_CONTROL_NOT_GRANTED', 403);
        if (!allowed(freshGrant, view.process)) throw refuse('SCREEN_PROGRAM_NOT_GRANTED', 403);
        if (!actionsOf(node, capabilities(freshGrant)).includes(action)) throw refuse('SCREEN_ACTION_NOT_AVAILABLE', 403);
        if (!taskEnabled(taskOf(type))) throw refuse('SCREEN_TURNED_OFF_BY_OPERATOR', 403);
        // From here the action may have happened, so an error is an unknown outcome and not a refusal.
        if(activeTask)activeViewGrants.reserveAction({...activeTask,action});
        receipt = await execute({ type, expected, hwnd: view.hwnd, selector: target.selector, ...(type === 'set_value' ? { text: typed } : {}),
          ...(type === 'scroll' ? { amount: action === 'scroll_up' ? 'LargeDecrement' : 'LargeIncrement' } : {}) }).catch(() => null);
      } finally { turn.finish(holder); }
      if (receipt?.refusal === 'DESKTOP_ACTUATOR_BUSY') throw refuse('SCREEN_BUSY');
      if (receipt?.refusal) throw refuse(/^DESKTOP_TRACTION_/.test(receipt.refusal) ? 'SCREEN_CHANGED' : 'SCREEN_ACTION_REFUSED', 403);
      // Numbers of the old view may now mean something else.
      for (const [id, item] of views) if (item.hwnd === view.hwnd) views.delete(id);
      // Without a reading afterwards nobody knows what happened; "no change" needs one.
      const outcome = receipt?.success !== true || !receipt.after_hash || receipt.result?.readBack === false ? 'UNKNOWN' : receipt.verified === true ? 'CHANGED' : 'NO_CHANGE_SEEN';
      let next = null;
      try { next = await look({ holder, hwnd: view.hwnd, image, authorize,activeView:activeTask }); } catch (error) { next = { unavailable: error.message }; }
      if (done) turn.release(holder);
      return { outcome, action, element, receiptId: receipt?.action_id ?? null, view: { ...next, turn: turn.status(holder) } };
    },
    release: ({ holder = 'local' } = {}) => ({ released: turn.release(holder), turn: turn.status(holder) }),
  };
}
