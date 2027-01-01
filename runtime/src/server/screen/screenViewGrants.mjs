// Process-local consent for one selected view. No route or model may mint this.
// Only a trusted local operator selection/approval adapter may hold the operator facet, and only the
// runtime's own standing-mandate admission service may hold the mandate facet. A mandate task grant
// carries a technical lifetime that renews while its admission still passes; owner grants never renew.
// The screen reader receives the read-only facet; neither scope IDs nor grant details leave in a view.
import { randomUUID } from 'node:crypto';

const MAX_TASK_MS = 60 * 60_000, MAX_MS = 15 * 60_000, MAX_ACTIVE = 32, MAX_TASK_ACTIONS=32;
export const SELECTED_TASK_ACTIONS=Object.freeze(['click','type','toggle','select','scroll_up','scroll_down']);
const NAVIGATION_PROCESSES=new Set(['chrome','msedge','firefox']);
const denied = () => Object.assign(new Error('SCREEN_ACTIVE_VIEW_NOT_GRANTED'), { status: 403 });
const positiveInt = n => Number.isSafeInteger(n) && n > 0;
const holderOk = s => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s);
const deviceOk = s => typeof s === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(s);
const processKey = s => typeof s === 'string' && s.length <= 120 ? s.toLowerCase().replace(/\.exe$/, '') : '';
const rectOf = r => r && ['x','y','width','height'].every(k => Number.isFinite(r[k])) && r.width > 0 && r.height > 0
  ? {x:r.x,y:r.y,width:r.width,height:r.height} : null;
const processBirthOk = v => typeof v==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,7}Z$/.test(v) && Number.isFinite(Date.parse(v));
const runtimeIdOk = v => typeof v==='string' && v.length<=160 && /^-?\d+(?:,-?\d+)*$/.test(v);
export function screenViewTargetOf(w) {
  const process = processKey(w?.processName), rect = rectOf(w?.rect), title = w?.name;
  const processBirth=w?.processBirth, windowRuntimeId=w?.windowRuntimeId, className=w?.className;
  if (!positiveInt(w?.hwnd) || !positiveInt(w?.processId) || !process || typeof title !== 'string' || !title || title.length > 300 || !rect || !processBirthOk(processBirth) || !runtimeIdOk(windowRuntimeId) || typeof className!=='string' || !className || className.length>160) throw denied();
  return Object.freeze({hwnd:w.hwnd,processId:w.processId,process,title,processBirth,windowRuntimeId,className,rect:Object.freeze(rect)});
}
export function screenViewTargetMatches(target, w, {allowNavigation=false} = {}) {
  try {
    const current = screenViewTargetOf(w);
    return current.hwnd === target.hwnd && current.processId === target.processId && current.process === target.process &&
      (allowNavigation===true&&NAVIGATION_PROCESSES.has(target.process)||current.title === target.title) && current.processBirth===target.processBirth && current.windowRuntimeId===target.windowRuntimeId && current.className===target.className && ['x','y','width','height'].every(k => current.rect[k] === target.rect[k]);
  } catch { return false; }
}

/** Internal authority/reader split. This does not authenticate a user or implement an approval UI. */
export function createScreenViewGrants({ now = Date.now } = {}) {
  const grants = new Map();
  // An expired renewable grant survives one extra lifetime in the map so a still-admitted task can
  // renew it on its next check; past that grace it is swept like any other expired grant.
  const sweep = () => { const at = now(); if (!Number.isSafeInteger(at)) throw denied(); for (const [id,g] of grants) if (at < g.issuedAt || (g.expiresAt <= at && !(g.renewable && at < g.expiresAt + g.ttlMs))) grants.delete(id); return at; };
  function mint({holder,device,selectedWindow,image=false,ttlMs,admission=null},task=null){
    const at=sweep();
    if(!holderOk(holder)||!deviceOk(device)||typeof image!=='boolean'||!positiveInt(ttlMs)||ttlMs>(task?MAX_TASK_MS:MAX_MS)||grants.size>=MAX_ACTIVE)throw denied();
    if(admission!==null&&typeof admission!=='function')throw denied();
    if(admission)admission();
    const target=screenViewTargetOf(selectedWindow),id=randomUUID();
    if(!Number.isSafeInteger(at)||!Number.isSafeInteger(at+ttlMs))throw denied();
    if(task?.allowNavigation&&!NAVIGATION_PROCESSES.has(target.process))throw denied();
    grants.set(id,Object.freeze({holder,device,target,image,issuedAt:at,expiresAt:at+ttlMs,ttlMs,admission,
      actions:Object.freeze(task?.actions||[]),remaining:task?.actionLimit||0,allowNavigation:task?.allowNavigation===true,renewable:task?.renewable===true}));
    return id;
  }
  function checked({id,holder,device,image=false,action}={}){
    const at=sweep();let grant=grants.get(id);
    if(!grant||!holderOk(holder)||!deviceOk(device)||grant.holder!==holder||grant.device!==device||typeof image!=='boolean'||(image&&!grant.image))throw denied();
    if(grant.admission)try{grant.admission();}catch{grants.delete(id);throw denied();}
    if(grant.expiresAt<=at){
      // Renewal is not a new consent: it extends only a mandate-admitted grant whose admission
      // has just passed again above. Any other expired grant is gone.
      if(!grant.renewable){grants.delete(id);throw denied();}
      grant=Object.freeze({...grant,expiresAt:at+grant.ttlMs});
      grants.set(id,grant);
    }
    if(action!==undefined&&(!grant.actions.includes(action)||grant.remaining<=0))throw denied();
    return grant;
  }
  function taskSpec({actions,actionLimit,allowNavigation=false}={}){
    if(typeof allowNavigation!=='boolean'||!positiveInt(actionLimit)||actionLimit>MAX_TASK_ACTIONS||
      !Array.isArray(actions)||!actions.length||actions.length>SELECTED_TASK_ACTIONS.length||new Set(actions).size!==actions.length||
      actions.some(a=>!SELECTED_TASK_ACTIONS.includes(a)))throw denied();
    return {actions:[...actions],actionLimit,allowNavigation};
  }
  const publicGrant=grant=>{const {admission,...safe}=grant;return Object.freeze(safe);};
  const operator = Object.freeze({
    // Separate read-only and task scopes. A read-only approval cannot be upgraded by the model.
    approveLocalSelection(args={}){return mint(args);},
    approveLocalTask({actions,actionLimit,allowNavigation=false,...args}={}){
      if(typeof args.admission!=='function')throw denied();
      return mint(args,taskSpec({actions,actionLimit,allowNavigation}));
    },
    revoke(id) { return grants.delete(id); },
    revokeAll() { grants.clear(); },
  });
  const mandate = Object.freeze({
    // Standing-mandate admission only; the runtime's admission service is the sole holder.
    // Admission is required, runs at mint and again at every authorize/reserve, and an expired
    // grant renews only while admission keeps passing. Same target identity and action budget
    // as an owner-selected task: the mandate replaces the per-window selection, not the bounds.
    approveTask({actions,actionLimit,allowNavigation=false,...args}={}){
      if(typeof args.admission!=='function')throw denied();
      return mint(args,{...taskSpec({actions,actionLimit,allowNavigation}),renewable:true});
    },
  });
  const reader = Object.freeze({
    authorize(args={}) {return publicGrant(checked(args));},
    // Reserve immediately before dispatch. Unknown outcomes consume an action; never auto-credit/replay.
    reserveAction(args={}){
      if(typeof args.action!=='string')throw denied();
      const grant=checked(args), next=Object.freeze({...grant,remaining:grant.remaining-1});
      grants.set(args.id,next);return publicGrant(next);
    },
  });
  return Object.freeze({operator,reader,mandate});
}
