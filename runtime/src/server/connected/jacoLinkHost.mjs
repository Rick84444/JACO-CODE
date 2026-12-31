// JACO Link host connector: outbound only. This is a transport for the one
// Windows Aura, not a second executor or a cloud mirror of local memory.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { validateRemoteCall, validateAuraCallRequest, MAX_RESPONSE_BYTES, boundPlanResponse, makeLinkCapabilityAdvertisement, validateOwnerScreenIntent, validateOwnerScreenIntentRevoke, validateOwnerScreenCandidates, validateOwnerScreenSelection, validateOwnerScreenReadDispatch,validateOwnerScreenActionDispatch,ownerTaskScope,ownerImageScope } from '../../../../site/jacocode.com/link-protocol.mjs';

const DEFAULT_ORIGIN = 'https://jacocode.com';
// Cloudflare (jacocode.com) is the only production Link control plane: it owns account rooms,
// pairing and revocation. The Render validation relays are retired as Link origins.
const TRUSTED_ORIGINS = new Set([DEFAULT_ORIGIN]);
const CODE = /^[A-Za-z0-9_-]{18,28}$/;
const PROGRESS_MS = 1000, WORK_MS = 2000, SCREEN_MS = 600, SCREEN_WATCH_MS = 90_000;
const RETRY_MS = 10_000, REFUSED_RETRY_MS = 60_000;
// A ping goes out this often. Two unanswered in a row end the connection: one alone can be this computer catching up
// after standing still, with the answer waiting unread.
const HEARTBEAT_MS = 20_000, MISSED_PINGS = 2;
// Only the relay itself can end a pairing. A 403 without one of these comes from something in between.
const DEVICE_REFUSED = new Set(['LINK_ACCOUNT_NOT_ALLOWED','DEVICE_INVALID','HOST_TOKEN_EXPIRED','DEVICE_REVOKED']);
// The relay's own error code from a refused handshake, or null. Bounded in size and time.
function refusalCode(response) {
  return new Promise(resolve=>{
    let text='',timer=null;
    const done=()=>{clearTimeout(timer);let code=null;try{code=JSON.parse(text).error;}catch{}
      resolve(/^[A-Z][A-Z0-9_]{2,60}$/.test(code)?code:null);};
    timer=setTimeout(done,3000);timer.unref?.();
    response.on?.('data',part=>{if(text.length<4096)text+=part;});
    for(const event of ['end','error','close'])response.on?.(event,done);
    response.resume();
  });
}
const localUpgradeFiles = new WeakMap();
const json = (value) => JSON.stringify(value);
const validHostToken = x => typeof x==='string' && x.length>80 && x.length<1600;
const fileSafe = file => {
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw Error('LINK_TOKEN_SYMLINK');
  const dir=path.dirname(file);
  if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) throw Error('LINK_STATE_DIR_SYMLINK');
};
function writeState(file,value) {
  fileSafe(file);
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const temp=file+'.'+process.pid+'.tmp';
  try {
    fs.writeFileSync(temp,JSON.stringify(value,null,2),{mode:0o600,flag:'wx'});
    fs.renameSync(temp,file);
  } finally {try{fs.rmSync(temp,{force:true});}catch{}}
}
function readState(file){
  fileSafe(file);
  try {return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){
    if(error?.code==='ENOENT')return null;
    throw error;
  }
}
const isLocal = input => {
  try {const u=new URL(input);return u.protocol==='http:' && ['127.0.0.1','[::1]'].includes(u.hostname) && !u.username && !u.password && (u.pathname==='/'||u.pathname==='');}
  catch {return false;}
};

/**
 * @param {{
 *   file?: string,
 *   localBaseUrl?: string,
 *   origin?: string,
 *   fetchImpl?: typeof fetch,
 *   websocketFactory?: (url:string, options:any)=>any,
 *   onStatus?: (value:any)=>void,
 *   schedule?: typeof setTimeout,
 *   cancel?: typeof clearTimeout,
 *   wake?: {describe:()=>Promise<any>, wake:(mac:string)=>Promise<any>}|null
 *   healthProvider?: (()=>Promise<any>)|null,
 *   healthEveryMs?: number,
 *   heartbeatMs?: number,
 *   identityProvider?: (()=>Promise<{name:string, machineId:string}>)|null
 *   capabilityVersion?: (()=>string|Promise<string>)|null,
 *   mailProvider?: (()=>string[])|null,
 *   ownerScreen?: {candidates:(args:any)=>Promise<any>,approve:(args:any)=>string,revoke:(id:string)=>any,read?:(args:any)=>Promise<any>,approveTask?:(args:any)=>string,action?:(args:any)=>Promise<any>}|null
 * }} [options]
 */
export function createJacoLinkHost({
  file, localBaseUrl='http://127.0.0.1:3000', origin=DEFAULT_ORIGIN,
  fetchImpl=fetch, websocketFactory=(url,options)=>new WebSocket(url,options),
  onStatus=()=>{}, schedule=setTimeout, cancel=clearTimeout, wake=null, healthProvider=null, healthEveryMs=300_000, heartbeatMs=HEARTBEAT_MS, identityProvider=null, capabilityVersion=null, mailProvider=null, ownerScreen=null,
}={}) {
  if(!file || !isLocal(localBaseUrl)) throw Error('LINK_REQUIRES_LOCAL_AURA');
  if(!TRUSTED_ORIGINS.has(origin))
    throw Error('LINK_ORIGIN_NOT_TRUSTED');
  let saved=readState(file);
  if(saved&&(saved.hostToken||saved.pending)&&((saved.origin||DEFAULT_ORIGIN)!==origin))throw Error('LINK_PAIRING_ORIGIN_MISMATCH');
  let state='DISCONNECTED', error=null, socket=null, timer=null;
  let stopped=false, pendingCalls=0;
  const pendingAttention = new Map();
  // Receipt-only, process-local inbox for the future native operator selection affordance.
  // Never a screen grant; no HTTP route, model access, capture, or actuator call.
  const ownerScreenInbox=new Map();
  function pruneOwnerScreenInbox(){
    const at=Date.now();
    for(const [revision,row] of ownerScreenInbox)
      if(row.expiresAtMs<=at||(row.intent&&row.intent.issuedAtMs>at)){revokeOwnerScreenRow(row);ownerScreenInbox.delete(revision);}
  }
  function pendingScreenIntents(){
    if(stopped||socket?.readyState!==1||!saved?.deviceId){clearOwnerScreenInbox();return [];}
    pruneOwnerScreenInbox();
    return [...ownerScreenInbox.values()].filter(row=>!row.revoked&&row.intent).map(row=>({...row.intent}));
  }
  function cancelCandidateRefresh(row){
    if(row?.refreshTimer!=null){cancel(row.refreshTimer);row.refreshTimer=null;}
  }
  function revokeOwnerScreenRow(row){
    cancelCandidateRefresh(row);
    if(row?.scopeId){try{ownerScreen?.revoke(row.scopeId);}catch{/* closed reader must also check live local scope */}row.scopeId=null;}
    if(row){row.candidates=null;row.verify=null;row.admission=null;}
  }
  function clearOwnerScreenInbox(){for(const row of ownerScreenInbox.values())revokeOwnerScreenRow(row);ownerScreenInbox.clear();}
  const ownerScreenRowCurrent=(candidate,row)=>socket===candidate&&candidate.readyState===1&&!stopped&&saved?.deviceId===row.intent.deviceId&&
    ownerScreenInbox.get(row.intent.revision)===row&&!row.revoked&&Date.now()<row.expiresAtMs;
  const candidateRetryMs=5000, candidateDeadlineMs=30000;
  function scheduleCandidateRetry(candidate,row,delay){
    if(row.selectionAttempted||!ownerScreenRowCurrent(candidate,row)||row.collecting||row.refreshTimer!=null)return;
    const next=Date.now()+delay;
    if(next>=row.expiresAtMs)return;
    row.refreshTimer=schedule(()=>{
      row.refreshTimer=null;
      void sendOwnerScreenCandidates(candidate,row);
    },Math.max(1,delay));
    row.refreshTimer?.unref?.();
  }
  async function sendOwnerScreenCandidates(candidate,row){
    if(row.selectionAttempted||!ownerScreenRowCurrent(candidate,row)||row.collecting)return;
    row.candidates=null;row.verify=null;row.admission=null;
    let pending=null, timer=null, timeout=false, delay=candidateRetryMs;
    const mark=code=>{if(ownerScreenRowCurrent(candidate,row))row.candidateState=code;};
    const release=()=>{if(row.collecting===pending)row.collecting=null;};
    const retry=()=>{if(delay===candidateRetryMs){row.candidateFailures=(row.candidateFailures||0)+1;if(row.candidateFailures>=3)delay=60000;}scheduleCandidateRetry(candidate,row,delay);};
    try{
      if(typeof ownerScreen?.candidates!=='function'){mark('PROVIDER_NOT_READY');return;}
      mark('COLLECTING');
      pending=Promise.resolve().then(()=>{if(row.selectionAttempted||!ownerScreenRowCurrent(candidate,row))throw new Error('CANDIDATE_STALE');return ownerScreen.candidates({image:ownerImageScope(row.intent.scope),task:ownerTaskScope(row.intent.scope)});});
      row.collecting=pending;
      const limit=Math.min(candidateDeadlineMs,Math.max(1,row.expiresAtMs-Date.now()));
      const deadlineAt=Date.now()+limit;
      const expired=new Promise((_,reject)=>{timer=schedule(()=>{timeout=true;reject(new Error('CANDIDATE_DEADLINE'));},limit);timer?.unref?.();});
      const answer=await Promise.race([pending,expired]);
      if(row.selectionAttempted||!ownerScreenRowCurrent(candidate,row))return;
      if(Date.now()>=deadlineAt){mark('CANDIDATE_TIMEOUT');return;}
      if(typeof answer?.verify!=='function'||typeof answer?.authorize!=='function'||!Array.isArray(answer.candidates)||answer.candidates.length>8){mark('INVALID_RESPONSE');return;}
      const map=new Map(),descriptors=[];
      const expiresAtMs=Math.min(row.expiresAtMs,Date.now()+60000);
      for(const win of answer.candidates){
        if(!win||typeof win!=='object')continue;
        if(row.intent.task?.allowNavigation&&!['chrome','msedge','firefox'].includes(win.processName))continue;
        const token=randomBytes(16).toString('hex'),descriptor={token,label:win.name,process:win.processName};
        const probe={type:'owner_screen_candidates',revision:row.intent.revision,deviceId:row.intent.deviceId,expiresAtMs,candidates:[descriptor]};
        if(!validateOwnerScreenCandidates(probe))continue;
        map.set(token,win);descriptors.push(descriptor);
      }
      const message={type:'owner_screen_candidates',revision:row.intent.revision,deviceId:row.intent.deviceId,expiresAtMs,candidates:descriptors};
      if(!validateOwnerScreenCandidates(message)||!ownerScreenRowCurrent(candidate,row)){mark('INVALID_RESPONSE');return;}
      row.candidates=map;row.verify=answer.verify;row.admission=answer.authorize;row.candidateExpiry=expiresAtMs;
      try{candidate.send(json(message));}
      catch{row.candidates=null;row.verify=null;row.admission=null;mark('SEND_OUTCOME_UNKNOWN');delay=Math.max(1,expiresAtMs-Date.now());return;}
      mark(descriptors.length?'READY':'EMPTY');row.candidateFailures=0;
      delay=Math.max(1,expiresAtMs-Date.now());
    }catch(error){
      if(timeout){mark('CANDIDATE_TIMEOUT');}
      else if(error?.message==='MANDATE_REQUIRED'){mark('MANDATE_REQUIRED');delay=60000;}
      else if(error?.message==='SCREEN_ACTIVE_VIEW_NOT_GRANTED'){mark('SCREEN_NOT_GRANTED');delay=60000;}
      else if(error?.message==='SCREEN_PROVIDER_NOT_READY'){mark('PROVIDER_NOT_READY');}
      else if(error?.message!=='CANDIDATE_STALE'){mark('PROVIDER_REJECTED');}
    }finally{
      if(timer!=null)cancel(timer);
      if(timeout&&pending){
        // Never start another in-flight enumeration while the old provider call is unresolved.
        // Discard the late answer; retry only if the original intent is still current.
        void pending.then(()=>{release();retry();},()=>{release();retry();});
      }else{release();retry();}
    }
  }
  async function selectOwnerScreen(candidate,payload){
    if(socket!==candidate||candidate.readyState!==1||!saved?.deviceId)return;
    pruneOwnerScreenInbox();
    const selected=validateOwnerScreenSelection(payload),row=selected&&ownerScreenInbox.get(selected.revision);
    if(!row?.intent||selected.deviceId!==saved.deviceId||!ownerScreenRowCurrent(candidate,row)||row.selectionAttempted||
      row.candidateExpiry!==selected.expiresAtMs||!row.candidates?.has(selected.token)||typeof row.verify!=='function'||
      typeof ownerScreen?.approve!=='function'||typeof ownerScreen?.revoke!=='function')return;
    row.selectionAttempted=true;cancelCandidateRefresh(row);
    const target=row.candidates.get(selected.token),verify=row.verify,admission=row.admission;
    row.candidates=null;row.verify=null;row.admission=null;
    let state='HOST_SELECTION_REFUSED';
    try{
      const fresh=await verify(target);
      if(!ownerScreenRowCurrent(candidate,row)||Date.now()>=selected.expiresAtMs)return;
      const ttlMs=row.expiresAtMs-Date.now();
      const params={holder:row.intent.holder,device:row.intent.deviceId,selectedWindow:fresh,image:ownerImageScope(row.intent.scope),ttlMs,admission};
      const scopeId=ownerTaskScope(row.intent.scope)?ownerScreen.approveTask?.({...params,...row.intent.task}):ownerScreen.approve(params);
      if(typeof scopeId!=='string')throw Error('SCREEN_ACTIVE_VIEW_NOT_GRANTED');
      row.scopeId=scopeId;
      if(!ownerScreenRowCurrent(candidate,row)){revokeOwnerScreenRow(row);return;}
      state='HOST_SCOPE_SELECTED';
    }catch{revokeOwnerScreenRow(row);}
    if(ownerScreenRowCurrent(candidate,row))try{candidate.send(json({type:'owner_screen_selection_ack',revision:row.intent.revision,deviceId:row.intent.deviceId,state}));}catch{revokeOwnerScreenRow(row);}
  }
  async function readOwnerScreen(candidate,payload){
    if(socket!==candidate||candidate.readyState!==1||!saved?.deviceId)return;
    pruneOwnerScreenInbox();
    const req=validateOwnerScreenReadDispatch(payload);
    if(!req)return;
    const respond=(status,body)=>{
      if(socket!==candidate||candidate.readyState!==1)return;
      const result=json({type:'rpc_result',id:req.id,status,body});
      if(result.length<=MAX_RESPONSE_BYTES)candidate.send(result);
      else candidate.send(json({type:'rpc_result',id:req.id,status:413,body:{error:'SCREEN_RESPONSE_TOO_LARGE'}}));
    };
    const row=ownerScreenInbox.get(req.revision);
    if(!row?.intent||!ownerScreenRowCurrent(candidate,row)||!row.scopeId||row.intent.deviceId!==req.deviceId||
      row.intent.holder!==req.holder||req.image!==ownerImageScope(row.intent.scope)||typeof ownerScreen?.read!=='function'){
      respond(403,{error:'SCREEN_ACTIVE_VIEW_NOT_GRANTED'});return;
    }
    if(row.reading){respond(409,{error:'SCREEN_ACTIVE_VIEW_BUSY'});return;}
    row.reading=true;pendingCalls++;
    const scopeId=row.scopeId;
    try{
      const body=await ownerScreen.read({holder:req.holder,device:req.deviceId,grantId:scopeId,image:req.image});
      if(!ownerScreenRowCurrent(candidate,row)||row.scopeId!==scopeId||body?.scope!==(ownerTaskScope(row.intent.scope)?'EXPLICIT_ACTIVE_TASK':'EXPLICIT_ACTIVE_VIEW')||body.control!==(ownerTaskScope(row.intent.scope)?'ACTIVE_VIEW_TASK':'ACTIVE_VIEW_READ_ONLY')){
        respond(403,{error:'SCREEN_ACTIVE_VIEW_NOT_GRANTED'});return;
      }
      respond(200,{success:true,...body});
    }catch{respond(403,{error:'SCREEN_ACTIVE_VIEW_NOT_GRANTED'});}
    finally{row.reading=false;pendingCalls--;}
  }
  async function actOwnerScreen(candidate,payload){
    if(socket!==candidate||candidate.readyState!==1||!saved?.deviceId)return;
    pruneOwnerScreenInbox();const req=validateOwnerScreenActionDispatch(payload);
    if(!req)return;
    const respond=(status,body)=>{
      if(socket!==candidate||candidate.readyState!==1)return;
      const result=json({type:'rpc_result',id:req.id,status,body});
      if(result.length<=MAX_RESPONSE_BYTES)candidate.send(result);
      else candidate.send(json({type:'rpc_result',id:req.id,status:503,body:{error:'OUTCOME_UNKNOWN'}}));
    };
    const row=ownerScreenInbox.get(req.revision);
    if(!row?.intent||!ownerScreenRowCurrent(candidate,row)||!row.scopeId||!ownerTaskScope(row.intent.scope)||
      row.intent.deviceId!==req.deviceId||row.intent.holder!==req.holder||req.image!==ownerImageScope(row.intent.scope)||
      !row.intent.task.actions.includes(req.action)||typeof ownerScreen?.action!=='function'){
      respond(403,{error:'SCREEN_ACTIVE_VIEW_NOT_GRANTED'});return;
    }
    if(row.reading){respond(409,{error:'SCREEN_ACTIVE_VIEW_BUSY'});return;}
    row.reading=true;pendingCalls++;const scopeId=row.scopeId;
    try{
      const body=await ownerScreen.action({holder:req.holder,device:req.deviceId,grantId:scopeId,viewId:req.viewId,element:req.element,action:req.action,
        ...(req.action==='type'?{text:req.text}:{}),image:req.image,done:req.done});
      if(body?.status==='WAITING_FOR_TURN'){respond(200,{status:'WAITING_FOR_TURN',turn:body.turn});return;}
      if(!['DONE','UNKNOWN'].includes(body?.status)||typeof body.actionId!=='string'){respond(503,{error:'OUTCOME_UNKNOWN'});return;}
      const safeReceipt={success:true,actionId:body.actionId,status:body.status,verified:body.verified===true,mandateId:body.mandateId,
        screen:{outcome:body.screen?.outcome,view:{unavailable:'SCREEN_ACTIVE_VIEW_NOT_GRANTED'}}};
      if(!ownerScreenRowCurrent(candidate,row)||row.scopeId!==scopeId){respond(200,safeReceipt);return;}
      respond(200,{...safeReceipt,screen:{...safeReceipt.screen,view:body.screen?.view||safeReceipt.screen.view}});
    }catch(error){
      if(['SCREEN_ACTIVE_VIEW_NOT_GRANTED','SCREEN_CHANGED','SCREEN_VIEW_UNKNOWN','SCREEN_VIEW_EXPIRED','SCREEN_ELEMENT_UNKNOWN','SCREEN_ACTION_NOT_AVAILABLE','SCREEN_SECRET_FIELD','PAYMENT_NEEDS_OPERATOR','SCREEN_BUSY','SCREEN_WORKSPACE_ACCESS_CHANGED','SCREEN_TURNED_OFF_BY_OPERATOR'].includes(error?.message))
        respond(403,{error:error.message});
      else respond(503,{error:'OUTCOME_UNKNOWN'});
    }finally{row.reading=false;pendingCalls--;}
  }
  function receiveOwnerScreenIntent(candidate,payload){
    if(socket!==candidate||candidate.readyState!==1||!saved?.deviceId)return;
    pruneOwnerScreenInbox();
    const intent=validateOwnerScreenIntent(payload);
    if(!intent||intent.deviceId!==saved.deviceId||ownerScreenInbox.has(intent.revision)||ownerScreenInbox.size>=32)return;
    const row={intent,expiresAtMs:intent.expiresAtMs,revoked:false};
    ownerScreenInbox.set(intent.revision,row);
    // Acknowledge in-memory receipt only. No user approval or selected window exists.
    try{candidate.send(json({type:'owner_screen_intent_ack',revision:intent.revision,deviceId:intent.deviceId,state:'HOST_RECEIVED_PENDING_UI'}));}catch{/* no replay */}
    void sendOwnerScreenCandidates(candidate,row);
  }
  function withdrawOwnerScreenIntent(candidate,payload){
    if(socket!==candidate||candidate.readyState!==1||!saved?.deviceId)return;
    pruneOwnerScreenInbox();
    const r=validateOwnerScreenIntentRevoke(payload);
    if(!r||r.deviceId!==saved.deviceId)return;
    const prior=ownerScreenInbox.get(r.revision);
    if(prior&&prior.expiresAtMs!==r.expiresAtMs)return;
    revokeOwnerScreenRow(prior);
    if(!prior&&ownerScreenInbox.size>=32)return;
    ownerScreenInbox.set(r.revision,{expiresAtMs:r.expiresAtMs,revoked:true});
  }
  const persist=data=>{saved={...data,origin};writeState(file,saved);};
  const status=()=>({
    state,error,configured:Boolean(saved?.hostToken),
    deviceId:saved?.deviceId||null,
    pairing:saved?.pending && saved.pending.mode!=='upgrade' && saved.pending.until>Date.now()
      ? {code:saved.pending.code,approvalUrl:origin+'/link/connect.html?code='+encodeURIComponent(saved.pending.code),expiresAt:new Date(saved.pending.until).toISOString()}
      : null,
    upgradeApproval:saved?.pending?.mode==='upgrade' && saved.pending.until>Date.now()
      ? {expiresAt:new Date(saved.pending.until).toISOString()} : null,
    pendingCalls,
    candidateRecovery:[...ownerScreenInbox.values()].filter(r=>r.intent&&!r.revoked&&r.expiresAtMs>Date.now()).reduce((all,r)=>{const key=r.candidateState||"PENDING";all[key]=(all[key]||0)+1;return all;},{}),
    remoteUrl:origin+'/link/remote.html',
    // Never return tokens or device secrets from the local status route.
  });
  const report=(next,reason=null)=>{state=next;error=reason;try{onStatus(status());}catch{}};
  const arm=(fn,ms)=>{if(timer)cancel(timer);if(!stopped)timer=schedule(fn,ms);};
  const root=origin+'/link/v1';
  const exchange=async (endpoint,init={})=>{
    const r=await fetchImpl(root+endpoint,{redirect:'error',signal:AbortSignal.timeout(10_000),...init});
    const result=await r.json().catch(()=>({error:'INVALID_LINK_RESPONSE'}));
    if(!r.ok)throw Error(result.error || 'LINK_HTTP_'+r.status);
    return result;
  };
  async function startPairing() {
    stopped=false;
    // A credential the relay already rejected is dead: never reconnect with
    // it and never claim a code is shown when none was created. Clear it so
    // this press creates a real pairing code + approval link.
    if(saved?.hostToken && (state==='AUTH_REQUIRED'||state==='REVOKED'))persist({});
    if(saved?.hostToken && state==='CONNECTED')return status();
    if(saved?.pending?.mode==='upgrade' && saved.pending.until>Date.now())throw Error('UPGRADE_TARGET_ALREADY_CONFIGURED');
    if(saved?.pending && saved.pending.until>Date.now()){
      report('AWAITING_ACCOUNT_APPROVAL');arm(()=>void poll(),1200);return status();
    }
    // Explicit reconnect press while not CONNECTED (CONNECTING/RECONNECTING
    // loop, a non-401/403 rejection, or a relay that never registers this
    // computer): the press must never be silent and never retry-only. Create
    // a real pairing code. Exchange first, so an unreachable relay shows its
    // exact error and changes nothing; keep the old credential until the new
    // approval replaces it, so a failed or expired pairing cannot unpair a
    // computer whose credential might still work.
    const result=await exchange('/start',{method:'POST'});
    if(!CODE.test(String(result.code||'')) || typeof result.pollToken!=='string' ||
        result.pollToken.length<30 || Number(result.expiresIn)!==600)throw Error('LINK_PAIR_RESPONSE_INVALID');
    if(saved?.hostToken && state==='CONNECTED')return status();
    const until=Date.now()+600000;
    persist({...(saved?.hostToken?{hostToken:saved.hostToken,deviceId:saved.deviceId}:{}),
      pending:{code:result.code,pollToken:result.pollToken,until}});
    // Stop the reconnect loop so it cannot overwrite the pairing state.
    if(timer)cancel(timer);timer=null;
    stopWakeReports();stopApprovalWatch();
    const stale=socket;socket=null;clearOwnerScreenInbox();
    try{stale?.close(1000,'Pairing restarted locally');}catch{}
    report('AWAITING_ACCOUNT_APPROVAL');
    arm(()=>{void poll().catch(e=>{report('PAIRING_ERROR',String(e.message).slice(0,130));arm(()=>void poll().catch(()=>{}),RETRY_MS);});},2500);
    return status();
  }
  // Called only by the local upgrade controller. No remote RPC or generic
  // credential accessor exposes the existing ticket or the new polling secret.
  let preparingUpgrade=false;
  async function issueUpgradeAttestation({version,nonce,pollHash,issuedAt}={}){
    if(!saved?.hostToken)throw Error('UPGRADE_SOURCE_NOT_PAIRED');
    if(!CODE.test(String(nonce||''))||!/^[A-Za-z0-9_-]{43}$/.test(pollHash||'')||
       !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(version||'')||!Number.isSafeInteger(issuedAt))
      throw Error('INVALID_UPGRADE_REQUEST');
    const result=await exchange('/enrollment/attest',{
      method:'POST',headers:{authorization:'Bearer '+saved.hostToken,'content-type':'application/json'},
      body:json({version,nonce,pollHash,issuedAt}),
    });
    return {requestId:result.requestId,expiresAt:result.expiresAt};
  }
  async function beginUpgradeFrom(source,version){
    if(preparingUpgrade||saved?.hostToken||saved?.pending?.until>Date.now())throw Error('UPGRADE_TARGET_ALREADY_CONFIGURED');
    if(typeof source?.issueUpgradeAttestation!=='function'||source===api||localUpgradeFiles.get(source)===localUpgradeFiles.get(api))throw Error('UPGRADE_SOURCE_INVALID');
    // Reserve the one active request before the asynchronous cloud operation.
    preparingUpgrade=true;
    try{
      const pollToken=randomBytes(32).toString('base64url'), issuedAt=Date.now();
      const request=await source.issueUpgradeAttestation({
        version,nonce:randomBytes(18).toString('base64url'),pollHash:createHash('sha256').update(pollToken).digest('base64url'),issuedAt,
      });
      const until=Date.parse(request?.expiresAt);
      if(!CODE.test(String(request?.requestId||''))||!Number.isFinite(until)||until<=Date.now()||until>issuedAt+610_000)
        throw Error('LINK_PAIR_RESPONSE_INVALID');
      persist({pending:{mode:'upgrade',code:request.requestId,pollToken,until}});
      stopped=false;
      report('AWAITING_ACCOUNT_APPROVAL');
      arm(()=>void poll(),1200);
      return status();
    } finally {preparingUpgrade=false;}
  }
  async function poll() {
    if(!saved?.pending || stopped)return;
    if(saved.pending.until<Date.now()){
      persist(saved.hostToken?{hostToken:saved.hostToken,deviceId:saved.deviceId}:{});
      report('PAIRING_EXPIRED');return;
    }
    try{
      const p=saved.pending;
      const r=p.mode==='upgrade'?await exchange('/enrollment/poll',{
        method:'POST',headers:{authorization:'Bearer '+p.pollToken,'content-type':'application/json'},
        body:json({requestId:p.code}),
      }):await exchange('/poll?code='+encodeURIComponent(p.code),{
        headers:{authorization:'Bearer '+p.pollToken},
      });
      if(r.state==='APPROVED') {
        if(!validHostToken(r.hostToken))throw Error('LINK_HOST_TICKET_INVALID');
        persist({hostToken:r.hostToken,deviceId:p.code});
        report('CONNECTING');connect();return;
      }
      if(r.state!=='PENDING')throw Error('LINK_PAIR_STATE_INVALID');
      arm(()=>void poll(),3000);
    }catch(e){
      if(/PAIR_EXPIRED|PAIR_ALREADY_DELIVERED|PAIRING_CREDENTIALS_REQUIRED/.test(e.message)){
        persist(saved?.hostToken?{hostToken:saved.hostToken,deviceId:saved.deviceId}:{});
        report('PAIRING_EXPIRED',e.message);return;
      }
      report('PAIRING_RETRY',String(e.message).slice(0,130));
      arm(()=>void poll(),RETRY_MS);
    }
  }
  // While a chat answer is being made, pass on which tools are used. Reading them is local and free; a miss changes nothing.
  function followTurn(id) {
    let last='[]',timer=null,ended=false;
    const target=socket;
    const look=async()=>{
      try{
        const r=await fetchImpl(localBaseUrl.replace(/\/$/,'')+'/api/aura/chat/progress/'+id,{redirect:'error',headers:{accept:'application/json'},signal:AbortSignal.timeout(3000)});
        const steps=r.ok?JSON.parse(await r.text()).steps:null;
        const text=JSON.stringify(steps);
        if(!ended&&Array.isArray(steps)&&text!==last&&socket===target&&target?.readyState===1){last=text;target.send(json({type:'rpc_progress',id,steps}));}
      }catch{/* the answer itself is what counts */}
      if(!ended){timer=setTimeout(()=>void look(),PROGRESS_MS);timer.unref?.();}
    };
    timer=setTimeout(()=>void look(),PROGRESS_MS);timer.unref?.();
    return ()=>{ended=true;clearTimeout(timer);};
  }
  async function respond(id,request) {
    pendingCalls++;
    const chat=request.path==='/api/aura/chat',stopFollowing=chat?followTurn(id):null;
    try{
      const method=request.method;
      const url=localBaseUrl.replace(/\/$/,'')+request.path;
      const options={method,redirect:'error',headers:{'accept':'application/json'}};
      if(method==='POST'){options.headers['content-type']='application/json';options.body=json(chat?{...request.body,turnId:id}:request.body||{});}
      const r=await fetchImpl(url,{...options,signal:AbortSignal.timeout(method==='GET'?15000:
        request.path==='/api/aura/chat'?265000:90000)});
      const text=await r.text();
      let body,status=r.status;
      if(text.length>MAX_RESPONSE_BYTES){
        // The plan is a read that must stay readable as it grows: send the bounded
        // summary (goal ids and verified evidence first) instead of refusing it.
        // Every other oversized answer still fails closed.
        try{body=request.path==='/api/aura/plan'&&r.ok?boundPlanResponse(JSON.parse(text)):null;}catch{body=null;}
        if(!body){body={error:'LOCAL_RESPONSE_TOO_LARGE'};status=502;}
      }
      else try{body=JSON.parse(text);}catch{body={error:'LOCAL_RESPONSE_INVALID_JSON'};}
      // Which assistant apps have something waiting: names only, never the text. Handing it over is a separate call.
      let mail=[];
      try{mail=(mailProvider?.()||[]).filter(app=>typeof app==='string'&&app.length<=40).slice(0,8);}catch{/* the answer itself is what counts */}
      socket?.readyState===1 && socket.send(json({type:'rpc_result',id,status,body,...(mail.length&&text.length<MAX_RESPONSE_BYTES-1000?{mail}:{})}));
      if(request.path==='/api/aura/work/screen'&&r.ok&&Number.isSafeInteger(body?.cursor))watchScreen(socket,body.cursor);
    }catch(e){
      socket?.readyState===1 && socket.send(json({
        type:'rpc_result',id,status:503,body:{
          error:request.method==='POST'?'LOCAL_RESULT_UNKNOWN':'LOCAL_SERVICE_UNAVAILABLE',
          // Never replay a mutation because of network uncertainty.
        },
      }));
    }finally{stopFollowing?.();pendingCalls--;}
  }
  // Local Aura can request operator/ChatGPT attention through the ONE existing
  // host WebSocket. This is an account-scoped inbox enqueue, NOT an LLM call.
  // No retry on ambiguous transport; reuse the same eventId if manually
  // reconciled. Neither the browser session nor model API credentials appear.
  function requestAttention(value) {
    const input=validateAuraCallRequest({type:'aura_call_requested',...value});
    if(!input.ok)return Promise.resolve({state:'REJECTED',error:input.error});
    if(!saved?.hostToken || socket?.readyState!==1)
      return Promise.resolve({state:'NOT_CONNECTED'});
    if(pendingAttention.has(input.eventId))return pendingAttention.get(input.eventId).promise;
    if(pendingAttention.size>=8)return Promise.resolve({state:'REJECTED',error:'TOO_MANY_PENDING_ATTENTION_REQUESTS'});
    let done;
    const promise=new Promise(resolve=>{done=resolve;});
    const timer=setTimeout(()=>{
      pendingAttention.delete(input.eventId);
      done({state:'UNKNOWN',error:'AURA_CALL_ACK_TIMEOUT'});
    },10_000);
    timer.unref?.();
    pendingAttention.set(input.eventId,{promise,timer,done});
    try {socket.send(json({type:'aura_call_requested',
      eventId:input.eventId,missionId:input.missionId,reason:input.reason}));}
    catch {
      clearTimeout(timer);pendingAttention.delete(input.eventId);
      done({state:'UNKNOWN',error:'AURA_CALL_SEND_OUTCOME_UNKNOWN'});
    }
    return promise;
  }
  function settleAttention(eventId,result) {
    const item=pendingAttention.get(eventId);
    if(!item)return;
    clearTimeout(item.timer);
    pendingAttention.delete(eventId);
    item.done(result);
  }
  function unknownAttention(error) {
    for(const eventId of pendingAttention.keys())
      settleAttention(eventId,{state:'UNKNOWN',error});
  }
  // How this computer can be woken, reported on connect and every 10 minutes. Another JACO device on the same
  // home network can then be picked automatically to wake it. No address leaves this machine except its MAC
  // and subnet, which stay in the account's private room.
  let wakeTimer=null;
  async function reportWake(target) {
    if(!wake||socket!==target||target.readyState!==1)return;
    try {
      const profile=await wake.describe();
      if(profile&&socket===target&&target.readyState===1)target.send(json({type:'wake_profile',profile}));
    } catch { /* No usable network interface: nothing to report. */ }
  }
  function startWakeReports(target) {
    if(!wake)return;
    stopWakeReports();
    void reportWake(target);
    wakeTimer=setInterval(()=>void reportWake(target),600_000);
    wakeTimer.unref?.();
  }
  function stopWakeReports() {if(wakeTimer)clearInterval(wakeTimer);wakeTimer=null;}
  // A new pending decision becomes one generic push to the phone (no text from the decision leaves the computer).
  // The first read only records what is already pending, so reconnecting never replays old decisions.
  let approvalTimer=null,seenApprovals=null;
  async function watchApprovals(target) {
    if(socket!==target||target.readyState!==1)return;
    try {
      const r=await fetchImpl(localBaseUrl.replace(/\/$/,'')+'/api/aura/workbench/approvals',{redirect:'error',signal:AbortSignal.timeout(10000)});
      const data=JSON.parse(await r.text());
      const ids=new Set((Array.isArray(data?.decisions)?data.decisions:Array.isArray(data?.items)?data.items:[]).map(a=>String(a?.id||'')).filter(Boolean));
      const fresh=seenApprovals?[...ids].some(id=>!seenApprovals.has(id)):false;
      seenApprovals=ids;
      if(fresh&&socket===target&&target.readyState===1)target.send(json({type:'notify',kind:'DECISION_NEEDED'}));
    } catch { /* Local service busy: try again on the next tick. */ }
  }
  function startApprovalWatch(target) {
    stopApprovalWatch();
    approvalTimer=setInterval(()=>void watchApprovals(target),30_000);
    approvalTimer.unref?.();
    void watchApprovals(target);
  }
  // Aura's mission steps go out as they happen. Nothing is sent while nothing happens, and nothing old is sent after a reconnect.
  let workTimer=null;
  // A page has the terminal open. New rows are sent for a short while; the page asks again as long as someone looks.
  // Nobody looking: nothing that a program prints leaves this computer.
  let screen=null;
  function watchScreen(target,cursor) {
    const until=Date.now()+SCREEN_WATCH_MS;
    if(screen?.target===target){screen.until=until;return;}
    stopScreen();
    const watch=screen={target,until,cursor,timer:null};
    const look=async()=>{
      if(screen!==watch)return;
      if(Date.now()>watch.until||socket!==target||target.readyState!==1){stopScreen();return;}
      try{
        const r=await fetchImpl(localBaseUrl.replace(/\/$/,'')+'/api/aura/work/screen/'+watch.cursor,{redirect:'error',headers:{accept:'application/json'},signal:AbortSignal.timeout(5000)});
        const data=r.ok?JSON.parse(await r.text()):null;
        if(screen!==watch||socket!==target||target.readyState!==1)return;
        if(Number.isSafeInteger(data?.cursor)){
          if(Array.isArray(data.rows)&&data.rows.length)target.send(json({type:'screen',rows:data.rows}));
          watch.cursor=data.cursor;
        }
      }catch{/* Local service busy: the number keeps the place. */}
      if(screen===watch){watch.timer=setTimeout(()=>void look(),SCREEN_MS);watch.timer.unref?.();}
    };
    watch.timer=setTimeout(()=>void look(),SCREEN_MS);watch.timer.unref?.();
  }
  function stopScreen() {if(screen?.timer)clearTimeout(screen.timer);screen=null;}
  function startWork(target) {
    stopWork();
    let after='now';
    const look=async()=>{
      try{
        const r=await fetchImpl(localBaseUrl.replace(/\/$/,'')+'/api/aura/work/feed/'+after,{redirect:'error',headers:{accept:'application/json'},signal:AbortSignal.timeout(5000)});
        const data=r.ok?JSON.parse(await r.text()):null;
        if(socket!==target||target.readyState!==1)return;
        if(Number.isSafeInteger(data?.cursor)){
          if(Array.isArray(data.items)&&data.items.length)target.send(json({type:'work',items:data.items}));
          after=data.cursor;
        }
      }catch{/* Local service busy: the cursor keeps the place. */}
      if(socket===target&&target.readyState===1){workTimer=setTimeout(()=>void look(),WORK_MS);workTimer.unref?.();}
    };
    void look();
  }
  function stopWork() {if(workTimer)clearTimeout(workTimer);workTimer=null;}
  function stopApprovalWatch() {if(approvalTimer)clearInterval(approvalTimer);approvalTimer=null;seenApprovals=null;}
  // Another computer of this account is asleep: send it the magic packet, and say plainly whether that worked.
  async function helpWake(target,payload) {
    const id=String(payload?.id||'');
    if(!wake||!/^[A-Za-z0-9_-]{8,100}$/.test(id)||typeof payload.mac!=='string')return;
    let reply;
    try {await wake.wake(payload.mac.toLowerCase());reply={type:'wake_sent',id,sent:true};}
    catch(error) {reply={type:'wake_sent',id,sent:false,error:String(error?.message||'WAKE_SEND_FAILED').slice(0,80)};}
    if(socket===target&&target.readyState===1)target.send(json(reply));
  }
  // Sleep, a changed network or a silent router can kill the connection without a word. Without this the computer kept
  // saying CONNECTED while no call could reach it. Cloudflare answers protocol pings itself, without waking the room.
  function startHeartbeat(target) {
    if(typeof target.ping!=='function'||typeof target.terminate!=='function')return;
    let missed=0;
    const alive=()=>{missed=0;};
    target.on('pong',alive);target.on('message',alive);
    const beat=setInterval(()=>{
      if(socket!==target||target.readyState!==1){clearInterval(beat);return;}
      if(missed>=MISSED_PINGS){clearInterval(beat);target.terminate();return;}
      missed++;
      try{target.ping();}catch{/* the next beat ends it */}
    },heartbeatMs);
    beat.unref?.();
    target.on('close',()=>clearInterval(beat));
  }
  function connect() {
    if(stopped || !saved?.hostToken)return;
    if(socket && (socket.readyState===0 || socket.readyState===1)){
      report(socket.readyState===1?'CONNECTED':'CONNECTING');return;
    }
    clearOwnerScreenInbox();
    report('CONNECTING');
    const url=origin.replace(/^https:/,'wss:')+'/link/ws?role=host';
    const candidate=websocketFactory(url,{headers:{authorization:'Bearer '+saved.hostToken},handshakeTimeout:10000});
    socket=candidate;
    candidate.on('open',()=>{if(socket===candidate){report('CONNECTED');void sendIdentity(candidate);void sendCapabilities(candidate);startWakeReports(candidate);startApprovalWatch(candidate);startWork(candidate);startHealth(candidate);startHeartbeat(candidate);}});
    candidate.on('message',raw=>{
      if(socket!==candidate)return;
      if(raw.length>64*1024)return;
      let payload;
      try {payload=JSON.parse(raw.toString());}catch{return;}
      if(payload?.type==='aura_call_ack' && typeof payload.eventId==='string') {
        // This acknowledges only persistence in the customer Link inbox.
        // No claim is made that ChatGPT itself received or answered the event.
        if(['PENDING_CHATGPT_SUBSCRIPTION','REJECTED','CONFLICT','UNKNOWN'].includes(payload.state))
          settleAttention(payload.eventId,{state:payload.state,
            ...(typeof payload.error==='string'?{error:payload.error.slice(0,130)}:{}),
            ...(payload.duplicate===true?{duplicate:true}:{})});
        return;
      }
      if(payload?.type==='owner_screen_intent'){receiveOwnerScreenIntent(candidate,payload);return;}
      if(payload?.type==='owner_screen_task_dispatch'){void actOwnerScreen(candidate,payload);return;}
      if(payload?.type==='owner_screen_read_dispatch'){void readOwnerScreen(candidate,payload);return;}
      if(payload?.type==='owner_screen_select'){void selectOwnerScreen(candidate,payload);return;}
      if(payload?.type==='owner_screen_intent_revoke'){withdrawOwnerScreenIntent(candidate,payload);return;}
      if(payload?.type==='wake_request'){void helpWake(candidate,payload);return;}
      const valid=validateRemoteCall(payload);
      if(!valid.ok){
        if(typeof payload?.id==='string')candidate.send(json({type:'rpc_result',id:payload.id,status:403,body:{error:valid.error}}));
        return;
      }
      void respond(valid.id,valid);
    });
    candidate.on('error',err=>{if(socket===candidate)report('RECONNECTING',String(err.message||err).slice(0,120));});
    candidate.on('unexpected-response',(_req,response)=>{
      if (socket !== candidate || stopped) {response.resume();return;}
      // ws leaves an intercepted HTTP response in CONNECTING. Retire this
      // attempt before closing so a late event cannot affect its replacement.
      socket = null;
      const status = response.statusCode;
      const refused=()=>{
        // Relay rejected the saved credential: it can never reconnect.
        // Clear it so the next Koppla datorn press starts real pairing.
        if(timer)cancel(timer);timer=null;
        persist({});
        report('AUTH_REQUIRED','Device credential expired or revoked');
        stopped=true;
      };
      if(status===401){response.resume();candidate.close();refused();return;}
      // RECONNECTING always means that a new attempt is planned.
      const brief=status===408||(status>=500&&status<600);
      arm(connect,brief?RETRY_MS:REFUSED_RETRY_MS);
      report('RECONNECTING','LINK_WS_HTTP_'+status);
      if(brief){response.resume();candidate.close();return;}
      const credential=saved?.hostToken;
      void refusalCode(response).then(code=>{
        candidate.close();
        // The operator stopped, paired again or a new attempt started meanwhile: this answer is old.
        if(!code||stopped||socket||saved?.hostToken!==credential||saved?.pending)return;
        if(status===403&&DEVICE_REFUSED.has(code))refused();
        else report('RECONNECTING',code);
      }).catch(e=>report('RECONNECTING',String(e?.message||e).slice(0,120)));
    });
    candidate.on('close',(code)=>{
      if(socket!==candidate)return;
      stopWakeReports();stopApprovalWatch();stopWork();stopScreen();clearOwnerScreenInbox();
      socket=null;
      unknownAttention('LINK_DISCONNECTED_OUTCOME_UNKNOWN');
      if(code===4003){stopped=true;persist({});report('REVOKED','Device revoked');return;}
      if(!stopped){report('RECONNECTING');arm(connect,RETRY_MS);}
    });
  }
  async function sendCapabilities(candidate){
    if(!capabilityVersion)return;
    try{
      const payload=makeLinkCapabilityAdvertisement(await capabilityVersion());
      if(payload&&socket===candidate&&candidate.readyState===1)candidate.send(json(payload));
    }catch{/* Optional metadata must not prevent a legacy host session from working. */}
  }
  // The computer's real name and machine id go first, so jacocode.com can name it and replace an older pairing of it.
  async function sendIdentity(candidate){
    if(!identityProvider)return;
    try{
      const {name,machineId}=await identityProvider();
      if(candidate.readyState===1&&(name||machineId))candidate.send(json({type:'host_identity',name:String(name||'').slice(0,64),machineId:String(machineId||'')}));
    }catch{/* An unnamed computer is shown as "Windows PC" until it can say who it is. */}
  }
  // Computer Health: a small summary (numbers and short labels, see computer-health.mjs) goes over the same
  // host socket when it connects and every few minutes, so jacocode.com can show this computer's state.
  let healthTimer=null;
  async function sendHealth(candidate=socket){
    if(!healthProvider||candidate?.readyState!==1)return;
    try{const health=await healthProvider();if(health&&candidate.readyState===1)candidate.send(json({type:'host_health',health}));}catch{/* the next interval tries again */}
  }
  function startHealth(candidate){
    if(!healthProvider)return;
    if(healthTimer)clearInterval(healthTimer);
    void sendHealth(candidate);
    healthTimer=setInterval(()=>void sendHealth(candidate),healthEveryMs);
    healthTimer.unref?.();
  }
  function resume(){
    stopped=false;
    // A pairing the user already started wins over reconnecting with the old
    // credential, also after a restart, so its code can still be approved.
    if(saved?.pending?.until>Date.now()) {report('AWAITING_ACCOUNT_APPROVAL');arm(()=>void poll(),1200);return;}
    if(saved?.hostToken){connect();return;}
    report('NOT_PAIRED');
  }
  function stop(){stopped=true;clearOwnerScreenInbox();stopWakeReports();stopApprovalWatch();stopWork();stopScreen();if(healthTimer){clearInterval(healthTimer);healthTimer=null;}if(timer)cancel(timer);timer=null;unknownAttention('LINK_STOPPED_OUTCOME_UNKNOWN');socket?.close(1000,'Stopped locally');socket=null;report('STOPPED');}
  function forgetLocal(){stop();persist({});report('NOT_PAIRED');}
  const api={startPairing,beginUpgradeFrom,issueUpgradeAttestation,resume,stop,forgetLocal,status,connect,requestAttention,sendHealth,pendingScreenIntents};
  localUpgradeFiles.set(api,process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file));
  return api;
}
