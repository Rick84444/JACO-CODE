import { runtimeIdentityLabel } from './runtime-identity.js';
import { createCall, callSupported } from './call.js';

// Android installation is independent of account, pairing and push permissions.
function setupAndroidInstall(){
  const standalone=matchMedia('(display-mode: standalone)');
  const brand=document.querySelector('.top .brand');
  if(!brand || standalone.matches || !(/Android/i.test(navigator.userAgent)||navigator.userAgentData?.platform==='Android'))return;
  const sv=navigator.language.startsWith('sv');
  const button=document.createElement('button');
  button.type='button';
  button.className='brand';
  const mark=brand.querySelector('.brand-mark').cloneNode(true);
  mark.textContent='↓';
  mark.setAttribute('aria-hidden','true');
  const label=document.createElement('span');
  label.textContent='JACO';
  const action=document.createElement('em');
  action.textContent=sv?'Installera':'Install';
  label.append(action);
  button.append(mark,label);
  brand.replaceWith(button);
  let pending=null;
  function offer(event){event.preventDefault();pending=event;}
  function finish(){
    pending=null;
    button.replaceWith(brand);
    window.removeEventListener('beforeinstallprompt',offer);
    window.removeEventListener('appinstalled',finish);
    standalone.removeEventListener('change',changed);
  }
  function changed(){if(standalone.matches)finish();}
  function help(){
    window.alert(sv?
      'Öppna sidan i Chrome på Android. Tryck på ⋮ och välj Lägg till på startskärmen. Välj Installera app om det visas, annars Skapa genväg. Du kan också använda JACO direkt här i webbläsaren.':
      'Open this page in Chrome on Android. Tap ⋮ → Add to Home screen. Choose Install app if available or Create shortcut. You can also use JACO directly in this browser.');
  }
  window.addEventListener('beforeinstallprompt',offer);
  window.addEventListener('appinstalled',finish);
  standalone.addEventListener('change',changed);
  button.addEventListener('click',async()=>{
    if(!pending){help();return;}
    const offerEvent=pending;
    pending=null;
    button.disabled=true;
    try{
      await offerEvent.prompt();
      if((await offerEvent.userChoice).outcome==='accepted')finish();
    }catch{if(button.isConnected)help();}
    finally{button.disabled=false;}
  });
}
setupAndroidInstall();

// JACO Remote: browser transport only. No secrets, plans or memory are
// stored in the cloud or in localStorage. Cloud transport is TLS, not E2EE.
const $=id=>document.getElementById(id);
const wsUrl=new URL('/link/ws?role=phone',location.href);
wsUrl.protocol=location.protocol==='https:'?'wss:':'ws:';
let socket=null,hosts=[],selected=null,online=false,chatBusy=false,goalBusy=false,reconnectTimer=null,activeView='chat';
const pending=new Map();
const LIMIT=80;
const views=['chat','call','plan','memory','decisions'];
function text(el,value){el.textContent=String(value??'');return el;}
function el(tag,css='',value=''){const n=document.createElement(tag);if(css)n.className=css;if(value!==undefined&&value!==null)n.textContent=String(value);return n;}
function show(id,on){$(id).hidden=!on;}
function error(message){const value=String(message||'');show('error',Boolean(value));text($('error'),value);}
function state(label,details){text($('state'),label);if(details!==undefined)text($('pcstate'),details);}
async function api(route,options={}){
  const response=await fetch('/link/v1'+route,{credentials:'same-origin',cache:'no-store',redirect:'error',...options});
  const result=await response.json().catch(()=>({error:'INVALID_SERVER_RESPONSE'}));
  if(!response.ok)throw Error(result.error||'HTTP_'+response.status);
  return result;
}
function wsSend(method,path,body=undefined,{timeout=95000}={}){
  if(!socket||socket.readyState!==WebSocket.OPEN||!selected)
    return Promise.reject(Error('PC_OFFLINE'));
  if(pending.size>LIMIT)return Promise.reject(Error('REMOTE_BUSY'));
  const id=crypto.randomUUID();
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{pending.delete(id);reject(Error(method==='POST'?'OUTCOME_UNKNOWN_CHECK_PC':'REQUEST_TIMEOUT'));},timeout);
    pending.set(id,{resolve,reject,timer});
    try{socket.send(JSON.stringify({type:'rpc',id,target:selected,method,path,...(body!==undefined?{body}:{})}));}
    catch(cause){clearTimeout(timer);pending.delete(id);reject(cause);}
  });
}
function clearPending(){
  for(const [id,request] of pending){clearTimeout(request.timer);request.reject(Error('CONNECTION_LOST_RESULT_UNKNOWN'));pending.delete(id);}
}
async function getHosts(){
  try{
    const response=await api('/hosts');
    hosts=(response.hosts||[]).filter(h=>h?.deviceId).slice(0,30);
    const active=hosts.filter(h=>h.online);
    if(!active.some(h=>h.deviceId===selected))selected=active[0]?.deviceId||null;
    const picker=$('host');picker.replaceChildren();
    for(const h of hosts){const option=el('option','',(h.label||'Windows PC')+' · '+h.deviceId.slice(0,8)+(h.online?' · online':' · offline'));option.value=h.deviceId;option.disabled=!h.online;picker.append(option);}
    picker.hidden=hosts.length<2;
    $('revoke').hidden=!selected;
    if(selected)picker.value=selected;
    show('pair',!selected);show('workspace',Boolean(selected));void refreshWake();
    state(socket?.readyState===WebSocket.OPEN && selected?'Connected':selected?'Connecting…':'No computer',
      selected?'JACO-konto · '+(hosts.find(h=>h.deviceId===selected)?.label||'Windows PC'):'Open JACO Link on Windows to pair.');
    if(socket?.readyState===WebSocket.OPEN && selected)await Promise.allSettled([refreshIdentity(),refresh(activeView)]);
    else text($('runtimeIdentity'),'Runtime ej ansluten');
  }catch(e){error('Could not read computers: '+e.message);}
}
async function refreshIdentity(){
  const hostAtStart=selected;
  if(!hostAtStart || socket?.readyState!==WebSocket.OPEN) {
    text($('runtimeIdentity'),'Runtime ej ansluten');
    return;
  }
  text($('runtimeIdentity'),'Kontrollerar runtime-version…');
  try {
    const data=await wsSend('GET','/api/runtime/identity',undefined,{timeout:15000});
    if(selected!==hostAtStart)return; // never attribute an old reply to another computer
    text($('runtimeIdentity'),runtimeIdentityLabel(data));
  } catch {
    if(selected===hostAtStart)text($('runtimeIdentity'),'Runtime identity not verified; status may be out of date');
  }
}
function connect(){
  if(socket && [0,1].includes(socket.readyState))return;
  clearTimeout(reconnectTimer);
  socket=new WebSocket(wsUrl);
  socket.addEventListener('open',()=>{online=true;error('');void getHosts();});
  socket.addEventListener('message',event=>{
    let msg;try{msg=JSON.parse(event.data);}catch{return;}
    if(msg.type==='rpc_result'&&pending.has(msg.id)){
      const item=pending.get(msg.id);pending.delete(msg.id);clearTimeout(item.timer);
      if(msg.status>=200&&msg.status<300)item.resolve(msg.body);
      else item.reject(Error(msg.body?.message||msg.body?.error||'REMOTE_HTTP_'+msg.status));
    }else if(msg.type==='wake_result')wakeResult(msg);
    else if(msg.type==='error')error('JACO Link: '+msg.error);
  });
  socket.addEventListener('close',()=>{
    online=false;state('Reconnecting…','Missions on the computer keep running even if the phone loses contact.');
    text($('runtimeIdentity'),'Runtime status out of date – the computer is not connected');
    clearPending();reconnectTimer=setTimeout(connect,5000);
  });
  socket.addEventListener('error',()=>{error('The connection dropped. JACO is trying to reconnect.');});
}
function card(title,body='',meta=''){
  const container=el('article','card');
  container.append(el('h3','',title),el('p','',body));
  if(meta)container.append(el('small','',meta));
  return container;
}
function controls(container,items){
  const row=el('div','actions');
  for(const {label,run,danger} of items){
    const button=el('button',danger?'danger':'',label);
    button.type='button';button.addEventListener('click',()=>void run());row.append(button);
  }
  container.append(row);
}
function insertMessage(role,content){
  const node=el('article','msg '+role);
  node.append(el('small','',role==='operator'?'YOU':'AURA'),el('div','',content));
  $('messages').append(node);
  while($('messages').children.length>60)$('messages').firstChild.remove();
  $('messages').scrollTop=$('messages').scrollHeight;
}
async function refreshChat(){
  const data=await wsSend('GET','/api/aura/chat/session',undefined,{timeout:20000});
  const messages=Array.isArray(data.messages)?data.messages.slice(-40):[];
  $('messages').replaceChildren();
  if(!messages.length)insertMessage('aura','Aura is on your Windows computer. What would you like to do?');
  for(const row of messages) if(['user','assistant'].includes(row.role))insertMessage(row.role==='user'?'operator':'aura',row.content||'');
}
async function sendChat(){
  const composer=$('question'), question=composer.value.trim();
  if(!question||chatBusy)return;
  const hostAtStart=selected;
  chatBusy=true;$('send').disabled=true;composer.value='';insertMessage('operator',question);
  try{
    const response=await wsSend('POST','/api/aura/chat',{
      message:question,interactionMode:'question',selectedProvider:'seer',
      connectedSession:{id:crypto.randomUUID(),source:'JACO Link Android'},
      messagesHistory:[],ragContext:[],
    },{timeout:275000});
    if(selected!==hostAtStart)return;
    const answer=response.reply||response.text||'Aura gave no answer.';
    const receipts=Array.isArray(response.toolReceipts)?response.toolReceipts.slice(0,6):[];
    const toolSummary=receipts.filter(r=>typeof r?.name==='string').map(r=>
      r.name.slice(0,50)+': '+(r.outcomeUnknown?'unknown outcome':r.ok?'OK':'failed')).join(', ');
    insertMessage('aura',toolSummary?answer+'\nVerktyg: '+toolSummary:answer);
  }catch(e){if(selected===hostAtStart)error('The message could not be confirmed: '+e.message);}
  finally{chatBusy=false;$('send').disabled=false;}
}
async function startGoal(){
  const composer=$('question'), goal=composer.value.trim();
  if(!goal||goalBusy)return;
  if(!confirm('Start the mission in the background on your Windows computer within the existing mandate?'))return;
  const hostAtStart=selected;
  goalBusy=true;$('start').disabled=true;composer.value='';
  insertMessage('operator','Bakgrundsuppdrag: '+goal);
  try{
    const r=await wsSend('POST','/api/aura/workbench/start-goal',{
      goal,executionMode:'autonomous',toolHint:null,
    },{timeout:95000});
    const id=r.goal?.id||r.mission?.id;
    if(!id)throw Error('UPPDRAG_ETABLERADE_INTE_ID');
    if(selected===hostAtStart){
      insertMessage('aura','Mission registered: '+id+'. Running is not confirmed yet. Follow the mission in Game plan. You can keep chatting here.');
    }
  }catch(e){if(selected===hostAtStart)error('Registration could not be confirmed. Check Game plan before sending the mission again: '+e.message);}
  finally{goalBusy=false;$('start').disabled=false;}
}
async function refreshPlan(){
  const data=await wsSend('GET','/api/aura/plan',undefined,{timeout:25000});
  const parent=$('plans');parent.replaceChildren();
  const plans=(data.plans||[]).slice(0,10);
  if(!plans.length){parent.append(card('No current plans','Aura shows the plan here once a mission exists.'));return;}
  for(const p of plans){
    const nodes=Array.isArray(p.nodes)?p.nodes:[];
    const group=card(p.mainGoal||p.goal||p.title||'Plan','',String(p.graphId||''));
    for(const node of nodes.slice(0,25)){
      const item=card(node.title||node.objective||'Step',node.objective||'',node.statusText||node.status||'Unknown');
      if(node.missionId){
        controls(item,[
          {label:'Change direction',run:async()=>{const instruction=prompt('Instruction for Aura about this mission:');if(!instruction?.trim())return;
            try{await wsSend('POST','/api/aura/workbench/missions/'+encodeURIComponent(node.missionId)+'/steer',{instruction:instruction.trim(),requestId:crypto.randomUUID()});await refreshPlan();}
            catch(e){error('The change could not be confirmed: '+e.message);}}},
          {label:'Stop',danger:true,run:async()=>{if(!confirm('Request stop of mission '+node.missionId+'?'))return;
            try{await wsSend('POST','/api/aura/workbench/missions/'+encodeURIComponent(node.missionId)+'/cancel',{});await refreshPlan();}
            catch(e){error('The stop could not be confirmed. Check Windows: '+e.message);}}}
        ]);
      }
      group.append(item);
    }parent.append(group);
  }
}
async function refreshMemory(){
  const data=await wsSend('GET','/api/aura/workbench/local-memory',undefined,{timeout:20000});
  const area=$('memories');area.replaceChildren();
  const entries=(data.entries||[]).slice(0,30);
  if(!entries.length){area.append(card('No saved memories','The local memory has no saved knowledge items right now.'));return;}
  for(const m of entries){
    const info=card(m.title||m.kind||'Knowledge',m.decisionSummary||'No decision rationale saved.',
      (m.status||'UNVERIFIED')+' · '+(m.updatedAt||'unknown time'));
    const evidence=Array.isArray(m.evidenceRefs)?m.evidenceRefs:[];
    if(evidence.length)info.append(el('small','','Evidence: '+evidence.join(', ').slice(0,800)));
    info.append(el('small','','Source: '+m.source+' · '+m.id));area.append(info);
  }
}
async function refreshDecisions(){
  const data=await wsSend('GET','/api/aura/workbench/approvals',undefined,{timeout:20000});
  const area=$('approvals');area.replaceChildren();
  const approvals=Array.isArray(data.items)?data.items:[];
  if(!approvals.length){area.append(card('No pending decisions','Aura has not asked for any approval.'));return;}
  const names={approve:'Approve',reject:'Reject',resume:'Resume',cancel:'Cancel',confirm:'Confirm'};
  for(const a of approvals.slice(0,25)){
    const latest=a.details?.latestReceipt;
    const receipt=latest ? ' · Verifierat: '+(latest.verified===true?'ja':'nej')+
      (latest.outcomeUnknown?' · Outcome uncertain':'') : '';
    const pane=card(a.title||a.id,a.reason||'Check this decision in Windows.',
      (a.risk||'UNKNOWN')+' · '+(a.kind||'Operator decision')+receipt);
    const choices=(Array.isArray(a.actions)?a.actions:[]).filter(action=>names[action]);
    if(choices.length)controls(pane,choices.map(action=>({
      label:names[action],danger:['reject','cancel'].includes(action),
      run:async()=>decision(a,action),
    })));
    area.append(pane);
  }
}
async function decision(a,choice){
  if(!a?.id || !Array.isArray(a.actions) || !a.actions.includes(choice))return;
  if(!confirm('Beslut: '+choice+' · '+(a.title||a.id)+' · Risk: '+(a.risk||'UNKNOWN')+'\n'+
    String(a.reason||'').slice(0,700)+'\n\nCarry out this decision on the Windows computer?'))return;
  try{
    await wsSend('POST','/api/aura/workbench/approvals/'+encodeURIComponent(a.id)+'/decision',{
      decision:choice,note:'Decision made by the operator in JACO Link Android',
    });error('');await refreshDecisions();
  }catch(e){error('The decision could not be confirmed. Check Windows: '+e.message);}
}
// Wake a sleeping or switched-off computer. JACO picks another of your devices on the same home network by itself.
const WAKE_ADVICE={
  NO_PROFILE:'This computer has not reported its network yet. Start JACO on it once while it is on.',
  WIFI_RARELY_WORKS:'This computer is on Wi-Fi. Wake-on-LAN rarely works over Wi-Fi from switched off.',
  WOL_DISABLED:'Windows has Wake on magic packet turned off for the network card.',
  FAST_STARTUP_ON:'Windows Fast Startup is on, which stops wake from shutdown. Sleep works.',
  OK:'',
};
const WAKE_STATE={
  REQUESTED:'Asking a device on your home network to wake the computer…',
  SENT:'Wake signal sent. Waiting for the computer to come online…',
  WOKE:'The computer is awake and connected.',
  HELPER_FAILED:'The helper device could not send the wake signal.',
  NO_HELPER:'No other JACO device is awake on the same home network. Keep JACO Lite running on a second computer or Raspberry Pi.',
  NO_PROFILE:WAKE_ADVICE.NO_PROFILE,ALREADY_ONLINE:'The computer is already online.',COOLDOWN:'Wait a few seconds before trying again.',
  UNKNOWN_DEVICE:'This computer is not paired.',REJECTED:'The wake request was rejected.',NOT_PERMITTED:'Not permitted.',
};
let wakeTarget=null;
async function refreshWake(){
  const box=$('wake');
  if(selected){box.hidden=true;return;}
  try{
    const data=await api('/wake');
    const offline=(data.computers||[]).find(c=>!c.online);
    if(!offline){box.hidden=true;return;}
    wakeTarget=offline.deviceId;
    const w=offline.wake||{};
    const advice=WAKE_ADVICE[w.advice]||'';
    text($('wakeText'),(offline.label||'Your computer')+' is offline. '+
      (w.ready?'A device on your home network can wake it.'+(advice?' '+advice:'')
        :(w.known?WAKE_STATE.NO_HELPER:WAKE_ADVICE.NO_PROFILE))+(w.verifiedAt?' Wake has worked before.':''));
    $('wakeButton').hidden=!(w.ready);
    box.hidden=false;
  }catch{box.hidden=true;}
}
function wakeResult(msg){
  text($('wakeText'),WAKE_STATE[msg.state]||'Wake status: '+String(msg.state||'').slice(0,40));
  if(msg.state==='WOKE')void getHosts();
}
function sendWake(){
  if(!wakeTarget||socket?.readyState!==WebSocket.OPEN)return;
  $('wakeButton').disabled=true;setTimeout(()=>{$('wakeButton').disabled=false;},30000);
  socket.send(JSON.stringify({type:'wake',id:crypto.randomUUID(),target:wakeTarget}));
  text($('wakeText'),WAKE_STATE.REQUESTED);
}
// Offline shell and push notifications. The notification text is generic; the decision itself is read in the app.
const b64bytes=text=>Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
async function setupPush(){
  if(!('serviceWorker' in navigator))return;
  let registration;
  try{registration=await navigator.serviceWorker.register('/link/sw.js',{scope:'/link/'});}catch{return;}
  if(!('PushManager' in window)||!('Notification' in window))return;
  const button=$('notify');
  const existing=await registration.pushManager.getSubscription().catch(()=>null);
  if(existing&&Notification.permission==='granted'){button.hidden=true;return;}
  if(Notification.permission==='denied')return;
  button.hidden=false;
  button.addEventListener('click',async()=>{
    button.disabled=true;
    try{
      if(await Notification.requestPermission()!=='granted')throw Error('PERMISSION_DENIED');
      const key=await api('/push/key');
      const subscription=existing||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64bytes(key.publicKey)});
      await api('/push/subscribe',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({subscription:subscription.toJSON()})});
      button.hidden=true;error('');
    }catch(e){
      button.disabled=false;
      error(String(e.message).includes('PUSH_NOT_CONFIGURED')?'Notifications are not switched on for this server yet.':'Notifications were not enabled: '+String(e.message).slice(0,80));
    }
  });
}
let call=null,micOn=true;
function callUi(){
  const on=Boolean(call?.active);
  $('callStart').hidden=on;$('callEnd').hidden=!on;$('callMic').hidden=!on;
}
function callStatus(message){text($('callStatus'),message);}
function callLog(who,message){
  const node=el('article','msg '+(who==='you'?'operator':'aura'));
  node.append(el('small','',who==='you'?'YOU':'AURA'),el('div','',message));
  $('callLog').append(node);while($('callLog').children.length>30)$('callLog').firstChild.remove();
  $('callLog').scrollTop=$('callLog').scrollHeight;
}
function setupCall(){
  if(!callSupported()){$('callStart').disabled=true;callStatus('This browser cannot do voice calls. Use Chrome on Android.');return;}
  call=createCall({send:(method,path,body)=>wsSend(method,path,body,{timeout:60000}),video:$('callVideo'),log:callLog,status:callStatus,onEnd:callUi});
  $('callStart').addEventListener('click',async()=>{$('callStart').hidden=true;$('callEnd').hidden=false;$('callMic').hidden=false;micOn=true;text($('callMic'),'Mute microphone');await call.start();callUi();});
  $('callEnd').addEventListener('click',()=>void call.hangUp());
  $('callMic').addEventListener('click',()=>{micOn=!micOn;call.mic(micOn);text($('callMic'),micOn?'Mute microphone':'Unmute microphone');});
}
function openFromHash(){const view=location.hash.slice(1);if(views.includes(view)&&selected)selectView(view);}
window.addEventListener('hashchange',openFromHash);
function selectView(view){
  if(!views.includes(view))return;
  activeView=view;
  for(const v of views)show(v,v===view);
  document.querySelectorAll('[data-view]').forEach(button=>{button.setAttribute('aria-current',button.dataset.view===view?'page':'false');});
  void refresh(view).catch(e=>error('Datorns svar saknas: '+e.message));
}
async function refresh(view){
  if(!selected || socket?.readyState!==WebSocket.OPEN)return;
  if(view==='chat')return refreshChat();
  if(view==='plan')return refreshPlan();
  if(view==='memory')return refreshMemory();
  if(view==='decisions')return refreshDecisions();
}
async function initialize(){
  try{
    const me=await api('/me');
    text($('pcstate'),'Inloggad som '+me.email);
    show('login',false);show('signout',true);connect();await getHosts();
    openFromHash();
  }catch(e){
    show('login',true);show('signout',false);show('workspace',false);show('pair',false);
    state('Sign-in required','Sign in with your JACO account.');
  }
}
document.querySelectorAll('[data-view]').forEach(btn=>btn.addEventListener('click',()=>selectView(btn.dataset.view)));
$('revoke').addEventListener('click',async()=>{
  if(!selected)return;
  if(!confirm('Revoke access for this Windows computer to JACO Link? It will have to be paired again.'))return;
  try{
    await api('/revoke',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({deviceId:selected})});
    selected=null;error('');await getHosts();
  }catch(e){error('The revocation could not be confirmed: '+e.message);}
});
$('signout').addEventListener('click',()=>{
  // Ends only this browser's site session. Paired computers stay paired; use Remove to revoke one.
  $('signout').disabled=true;socket?.close();
  fetch('/auth/logout',{method:'POST',credentials:'same-origin'}).finally(()=>location.reload());
});
$('retry').addEventListener('click',()=>{if(socket?.readyState!==1)connect();void getHosts();});
$('host').addEventListener('change',event=>{selected=event.target.value;void refreshIdentity();void refresh(activeView);});
$('send').addEventListener('click',()=>void sendChat());
$('question').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();void sendChat();}});
$('start').addEventListener('click',()=>void startGoal());
window.addEventListener('online',()=>{connect();void getHosts();});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){connect();void getHosts();}});
setInterval(()=>{if(document.visibilityState==='visible'&&online)void getHosts();},30000);
setupCall();
void setupPush();
$('wakeButton').addEventListener('click',sendWake);
void initialize();

// Decorative orb: stay still for people who ask for less motion.
if(matchMedia('(prefers-reduced-motion: reduce)').matches)document.querySelectorAll('.orb-video,.orb-mini').forEach(v=>{v.removeAttribute('autoplay');v.pause();});
