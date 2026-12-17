// JACO Link host connector: outbound only. This is a transport for the one
// Windows Aura, not a second executor or a cloud mirror of local memory.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { validateRemoteCall, validateAuraCallRequest, MAX_RESPONSE_BYTES, boundPlanResponse, makeLinkCapabilityAdvertisement } from '../../../../site/jacocode.com/link-protocol.mjs';

const DEFAULT_ORIGIN = 'https://jacocode.com';
// Cloudflare (jacocode.com) is the only production Link control plane: it owns account rooms,
// pairing and revocation. The Render validation relays are retired as Link origins.
const TRUSTED_ORIGINS = new Set([DEFAULT_ORIGIN]);
const CODE = /^[A-Za-z0-9_-]{18,28}$/;
const RETRY_MS = 10_000;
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
 *   identityProvider?: (()=>Promise<{name:string, machineId:string}>)|null
 *   capabilityVersion?: (()=>string|Promise<string>)|null
 * }} [options]
 */
export function createJacoLinkHost({
  file, localBaseUrl='http://127.0.0.1:3000', origin=DEFAULT_ORIGIN,
  fetchImpl=fetch, websocketFactory=(url,options)=>new WebSocket(url,options),
  onStatus=()=>{}, schedule=setTimeout, cancel=clearTimeout, wake=null, healthProvider=null, healthEveryMs=300_000, identityProvider=null, capabilityVersion=null,
}={}) {
  if(!file || !isLocal(localBaseUrl)) throw Error('LINK_REQUIRES_LOCAL_AURA');
  if(!TRUSTED_ORIGINS.has(origin))
    throw Error('LINK_ORIGIN_NOT_TRUSTED');
  let saved=readState(file);
  if(saved&&(saved.hostToken||saved.pending)&&((saved.origin||DEFAULT_ORIGIN)!==origin))throw Error('LINK_PAIRING_ORIGIN_MISMATCH');
  let state='DISCONNECTED', error=null, socket=null, timer=null;
  let stopped=false, pendingCalls=0;
  const pendingAttention = new Map();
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
  let epoch=0, starting=null;
  function startPairing(){
    if(starting)return starting;
    const run=epoch;
    starting=startOnce(run).finally(()=>{if(run===epoch)starting=null;});
    return starting;
  }
  async function startOnce(run) {
    if(preparingUpgrade)throw Error('UPGRADE_TARGET_ALREADY_CONFIGURED');
    stopped=false;
    if(saved?.hostToken){connect();return status();}
    if(saved?.pending?.mode==='upgrade' && saved.pending.until>Date.now())throw Error('UPGRADE_TARGET_ALREADY_CONFIGURED');
    if(saved?.pending?.until>Date.now()){resume();return status();}
    const result=await exchange('/start',{method:'POST'});
    if(run!==epoch)return status();
    if(!CODE.test(String(result.code||'')) || typeof result.pollToken!=='string' ||
        result.pollToken.length<30 || Number(result.expiresIn)!==600)throw Error('LINK_PAIR_RESPONSE_INVALID');
    const until=Date.now()+600000;
    persist({pending:{code:result.code,pollToken:result.pollToken,until}});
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
    if(starting||preparingUpgrade||saved?.hostToken||saved?.pending?.until>Date.now())throw Error('UPGRADE_TARGET_ALREADY_CONFIGURED');
    if(typeof source?.issueUpgradeAttestation!=='function'||source===api||localUpgradeFiles.get(source)===localUpgradeFiles.get(api))throw Error('UPGRADE_SOURCE_INVALID');
    // Reserve the one active request before the asynchronous cloud operation.
    const run=epoch;
    preparingUpgrade=true;
    try{
      const pollToken=randomBytes(32).toString('base64url'), issuedAt=Date.now();
      const request=await source.issueUpgradeAttestation({
        version,nonce:randomBytes(18).toString('base64url'),pollHash:createHash('sha256').update(pollToken).digest('base64url'),issuedAt,
      });
      if(run!==epoch)throw Error("UPGRADE_STOPPED");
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
    const run=epoch,p=saved?.pending;
    if(!p || stopped)return;
    if(saved.pending.until<Date.now()){persist({});report('PAIRING_EXPIRED');return;}
    try{

      const r=p.mode==='upgrade'?await exchange('/enrollment/poll',{
        method:'POST',headers:{authorization:'Bearer '+p.pollToken,'content-type':'application/json'},
        body:json({requestId:p.code}),
      }):await exchange('/poll?code='+encodeURIComponent(p.code),{
        headers:{authorization:'Bearer '+p.pollToken},
      });
      if(run!==epoch||saved?.pending!==p)return;
      if(p.until<=Date.now()){persist({});report('PAIRING_EXPIRED');return;}
      if(r.state==='APPROVED') {
        if(!validHostToken(r.hostToken))throw Error('LINK_HOST_TICKET_INVALID');
        persist({hostToken:r.hostToken,deviceId:p.code});
        report('CONNECTING');connect();return;
      }
      if(r.state!=='PENDING')throw Error('LINK_PAIR_STATE_INVALID');
      arm(()=>void poll(),3000);
    }catch(e){
      if(run!==epoch||saved?.pending!==p)return;
      if(/PAIR_EXPIRED|PAIR_ALREADY_DELIVERED|PAIRING_CREDENTIALS_REQUIRED/.test(e.message)){
        persist({});report('PAIRING_EXPIRED',e.message);return;
      }
      report('PAIRING_RETRY',String(e.message).slice(0,130));
      arm(()=>void poll(),RETRY_MS);
    }
  }
  async function respond(id,request) {
    const target=socket;
    pendingCalls++;
    try{
      const method=request.method;
      const url=localBaseUrl.replace(/\/$/,'')+request.path;
      const options={method,redirect:'error',headers:{'accept':'application/json'}};
      if(method==='POST'){options.headers['content-type']='application/json';options.body=json(request.body||{});}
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
      socket===target && socket?.readyState===1 && socket.send(json({type:'rpc_result',id,status,body}));
    }catch(e){
      socket===target && socket?.readyState===1 && socket.send(json({
        type:'rpc_result',id,status:503,body:{
          error:request.method==='POST'?'LOCAL_RESULT_UNKNOWN':'LOCAL_SERVICE_UNAVAILABLE',
          // Never replay a mutation because of network uncertainty.
        },
      }));
    }finally{pendingCalls--;}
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
      const ids=new Set((Array.isArray(data?.items)?data.items:[]).map(a=>String(a?.id||'')).filter(Boolean));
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
  let heartbeat=null;
  function stopReports(){
    stopWakeReports();stopApprovalWatch();
    clearInterval(healthTimer);healthTimer=null;
    clearInterval(heartbeat);heartbeat=null;
  }
  function connect() {
    if(stopped || !saved?.hostToken)return;
    if(socket)return;
    if(timer)cancel(timer);timer=null;
    report('CONNECTING');
    const url=origin.replace(/^https:/,'wss:')+'/link/ws?role=host';
    let candidate;
    try{candidate=websocketFactory(url,{headers:{authorization:'Bearer '+saved.hostToken},handshakeTimeout:10000});}
    catch{report('RECONNECTING');arm(connect,RETRY_MS);return;}
    socket=candidate;
    function disconnected(code){
      if(socket!==candidate)return;
      socket=null;stopReports();
      unknownAttention('LINK_DISCONNECTED_OUTCOME_UNKNOWN');
      if(code===4001){stopped=true;report('SUPERSEDED','Another host owns this connection');return;}
      if(code===4003){stopped=true;report('REVOKED','Device revoked');return;}
      if(code===401||code===403){stopped=true;report('AUTH_REQUIRED','Device credential expired or revoked');return;}
      if(!stopped){report('RECONNECTING');arm(connect,RETRY_MS);}
    }
    function drop(code){
      if(socket!==candidate)return;
      disconnected(code);
      candidate.terminate?.();
    }
    function watch(){
      if(typeof candidate.ping!=='function')return;
      let waiting=false;
      candidate.on('pong',()=>{waiting=false;});
      heartbeat=setInterval(()=>{
        if(socket!==candidate)return;
        if(waiting||candidate.readyState!==1)return drop();
        waiting=true;
        try{candidate.ping();}catch{drop();}
      },30000);
      heartbeat.unref?.();
    }
    candidate.on('open',()=>{if(socket===candidate){watch();report('CONNECTED');void sendIdentity(candidate);void sendCapabilities(candidate);startWakeReports(candidate);startApprovalWatch(candidate);startHealth(candidate);}});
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
      if(payload?.type==='wake_request'){void helpWake(candidate,payload);return;}
      const valid=validateRemoteCall(payload);
      if(!valid.ok){
        if(typeof payload?.id==='string')candidate.send(json({type:'rpc_result',id:payload.id,status:403,body:{error:valid.error}}));
        return;
      }
      void respond(valid.id,valid);
    });
    candidate.on('error',()=>drop());
    candidate.on('unexpected-response',(_req,response)=>{
      response.resume();
      drop(response.statusCode);
    });
    candidate.on('close',disconnected);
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
    if(!stopped && saved?.pending && timer)return;
    stopped=false;
    if(saved?.hostToken){connect();return;}
    if(saved?.pending?.until>Date.now()) {report('AWAITING_ACCOUNT_APPROVAL');arm(()=>void poll(),1200);}
    else report('NOT_PAIRED');
  }
  function stop(){
    stopped=true;epoch++;starting=null;stopReports();
    if(timer)cancel(timer);timer=null;
    unknownAttention('LINK_STOPPED_OUTCOME_UNKNOWN');
    const old=socket;socket=null;
    old?.close(1000,'Stopped locally');report('STOPPED');
  }
  function forgetLocal(){stop();persist({});report('NOT_PAIRED');}
  const api={startPairing,beginUpgradeFrom,issueUpgradeAttestation,resume,stop,forgetLocal,status,connect,requestAttention,sendHealth};
  localUpgradeFiles.set(api,process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file));
  return api;
}
