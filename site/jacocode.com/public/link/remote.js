import { mountChatAvatar } from './chat-avatar.js';
import { taskManagerSnapshot } from './task-manager.mjs';
import { runtimeIdentityLabel } from './runtime-identity.js';
// JACO Remote: browser transport only. No secrets, plans or memory are
// stored in the cloud or in localStorage. Cloud transport is TLS, not E2EE.
const $=id=>document.getElementById(id);
const chatAvatar=mountChatAvatar({node:$('link-avatar-chat'),send:wsSend});
const wsUrl=new URL('/link/ws?role=phone',location.href);
wsUrl.protocol=location.protocol==='https:'?'wss:':'ws:';
let socket=null,hosts=[],selected=null,online=false,chatBusy=false,goalBusy=false,reconnectTimer=null,activeView='chat';
const pending=new Map();
const LIMIT=80;
const views=['chat','plan','tasks','memory','decisions'];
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
    for(const h of hosts){const option=el('option','',(h.label||'Windows PC')+' · '+h.deviceId.slice(0,8)+(h.online?' · aktiv':' · offline'));option.value=h.deviceId;option.disabled=!h.online;picker.append(option);}
    picker.hidden=hosts.length<2;
    $('revoke').hidden=!selected;
    if(selected)picker.value=selected;
    show('pair',!selected);show('workspace',Boolean(selected));
    state(socket?.readyState===WebSocket.OPEN && selected?'Ansluten':selected?'Ansluter…':'Ingen dator',
      selected?'JACO-konto · '+(hosts.find(h=>h.deviceId===selected)?.label||'Windows PC'):'Öppna JACO Link på Windows för att parkoppla.');
    if(socket?.readyState===WebSocket.OPEN && selected)await Promise.allSettled([refreshIdentity(),refresh(activeView)]);
    else {text($('runtimeIdentity'),'Runtime ej ansluten');if(!selected)chatAvatar.clear();}
  }catch(e){error('Kunde inte läsa datorer: '+e.message);}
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
    if(selected===hostAtStart)text($('runtimeIdentity'),'Runtime-identitet ej verifierad; status kan vara inaktuell');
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
      else item.reject(Error(msg.body?.error||'REMOTE_HTTP_'+msg.status));
    }else if(msg.type==='error')error('JACO Link: '+msg.error);
  });
  socket.addEventListener('close',()=>{
    online=false;state('Återansluter…','Datorns uppdrag fortsätter även om mobilen tappar kontakten.');
    text($('runtimeIdentity'),'Runtime-status inaktuell – datorn är inte ansluten');
    clearPending();chatAvatar.clear();if(activeView==='tasks')taskStale('Frånkopplad. Visar senast hämtade uppgifter.');reconnectTimer=setTimeout(connect,5000);
  });
  socket.addEventListener('error',()=>{error('Anslutningen bröts. JACO försöker återansluta.');});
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
  node.append(el('small','',role==='operator'?'DU':'AURA'),el('div','',content));
  $('messages').append(node);
  while($('messages').children.length>60)$('messages').firstChild.remove();
  $('messages').scrollTop=$('messages').scrollHeight;
}
async function refreshChat(){
  void chatAvatar.show(selected);
  const data=await wsSend('GET','/api/aura/chat/session',undefined,{timeout:20000});
  const messages=Array.isArray(data.messages)?data.messages.slice(-40):[];
  $('messages').replaceChildren();
  if(!messages.length)insertMessage('aura','Aura finns på Windows-datorn. Vad vill du göra?');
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
    const answer=response.reply||response.text||'Aura l\u00e4mnade inget svar.';
    const receipts=Array.isArray(response.toolReceipts)?response.toolReceipts.slice(0,6):[];
    const toolSummary=receipts.filter(r=>typeof r?.name==='string').map(r=>
      r.name.slice(0,50)+': '+(r.outcomeUnknown?'ok\u00e4nt utfall':r.ok?'OK':'misslyckades')).join(', ');
    insertMessage('aura',toolSummary?answer+'\nVerktyg: '+toolSummary:answer);
  }catch(e){if(selected===hostAtStart)error('Meddelandet kunde inte bekr\u00e4ftas: '+e.message);}
  finally{chatBusy=false;$('send').disabled=false;}
}
async function startGoal(){
  const composer=$('question'), goal=composer.value.trim();
  if(!goal||goalBusy)return;
  if(!confirm('Starta uppdraget i bakgrunden p\u00e5 din Windows-dator inom befintligt mandat?'))return;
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
      insertMessage('aura','Uppdrag registrerat: '+id+'. K\u00f6rning \u00e4r inte bekr\u00e4ftad \u00e4n. F\u00f6lj uppdraget i Spelplan. Du kan forts\u00e4tta chatta h\u00e4r.');
    }
  }catch(e){if(selected===hostAtStart)error('Registreringen kunde inte bekr\u00e4ftas. Kontrollera Spelplan innan du skickar uppdraget igen: '+e.message);}
  finally{goalBusy=false;$('start').disabled=false;}
}
const MISSION_ID=/^[A-Za-z0-9_.:-]{1,120}$/;
const missionActions=new Set();
const missionLabels={ACTIVE:'Aktivt',BLOCKED:'Blockerat',AWAITING_VERIFICATION:'Väntar på verifiering',CANCELLED:'Stoppat',DONE:'Klart',FAILED:'Misslyckat'};
const phaseLabels={PLANNING:'Planerar',READY:'Redo',EXECUTING:'Utför',INTERRUPTED:'Avbrutet',BLOCKED:'Blockerat',CLOSED:'Avslutat'};
function operatorActions(missionId,allowed){
  if(!MISSION_ID.test(missionId))return [];
  const out=[];
  const action=(key,label,body=()=>({}),danger=false)=>out.push({label,danger,run:async()=>{
    if(missionActions.has(missionId))return;
    const args=body();if(args===null)return;
    missionActions.add(missionId);
    try{
      const answer=await wsSend('POST','/api/aura/workbench/missions/'+encodeURIComponent(missionId)+'/'+key,args);
      error(answer?.pending?'Stopp begärt. Ett pågående steg måste lämna sitt kvitto.':'');
      if(activeView==='tasks')await refreshTasks();else if(activeView==='plan')await refreshPlan();
    }catch(e){error('Åtgärden kunde inte bekräftas. Kontrollera uppdragets status innan du försöker igen: '+e.message);}
    finally{missionActions.delete(missionId);}
  }});
  if(allowed.pause)action('pause','Pausa');
  if(allowed.resume)action('resume','Återuppta');
  if(allowed.steer)action('steer','Ändra riktning',()=>{
    const instruction=prompt('Instruktion till Aura för detta uppdrag:')?.trim();
    return instruction?{instruction,requestId:crypto.randomUUID()}:null;
  });
  if(allowed.cancel)action('cancel','Stoppa',()=>confirm('Begär stopp av uppdrag '+missionId+'?')?{}:null,true);
  return out;
}
async function refreshPlan(){
  const data=await wsSend('GET','/api/aura/plan',undefined,{timeout:25000});
  const parent=$('plans');parent.replaceChildren();
  const missions=Array.isArray(data.missions)?data.missions:null;
  if(missions){
    const live=missions.filter(m=>MISSION_ID.test(m?.id||'')&&!['CANCELLED','DONE','FAILED'].includes(m.status));
    const section=el('section','mission-list');
    section.append(el('h3','','Uppdrag och styrning'));
    if(!live.length)section.append(card('Inga pågående uppdrag',''));
    for(const m of live){
      const stage=m.cancelRequested?'Stopp begärt':m.paused?'Pausat':phaseLabels[m.phase]||missionLabels[m.status]||'Status saknas';
      const n=Number.isSafeInteger(m.verifiedActions)&&m.verifiedActions>=0?m.verifiedActions:0;
      const item=card(m.id,n?('Verifierade verktygsåtgärder: '+n):'Inget verifierat utförandekvitto ännu.',stage);
      controls(item,operatorActions(m.id,m.controls||{}));section.append(item);
    }
    const recent=missions.filter(m=>MISSION_ID.test(m?.id||'')&&['CANCELLED','DONE','FAILED'].includes(m.status)).slice(0,5);
    if(recent.length){
      const history=el('details','mission-history');history.append(el('summary','','Senast avslutade uppdrag'));
      for(const m of recent)history.append(card(m.id,m.verifiedActions>0?('Verifierade verktygsåtgärder: '+m.verifiedActions):'Inget verifierat utförandekvitto.',missionLabels[m.status]));
      section.append(history);
    }
    parent.append(section);
  }
  if(data.graphUnavailable)parent.append(card('Spelplanen svarar inte','Kontrollerna ovan läses direkt från uppdragsloggen.'));
  const plans=(data.plans||[]).slice(0,10);
  if(!plans.length&&!data.graphUnavailable){parent.append(card('Inga aktuella planer','Aura visar planen här när ett uppdrag skapats.'));return;}
  for(const p of plans){
    const nodes=Array.isArray(p.nodes)?p.nodes:[];
    const group=card(p.title||p.mainGoal||p.goal||'Plan',p.intuition||p.objective||'',String(p.id||p.graphId||''));
    if(p.progress&&Number.isInteger(p.progress.done)&&Number.isInteger(p.progress.total))
      group.append(el('p','',p.progress.done+' av '+p.progress.total+' steg verifierade'));
    if(Array.isArray(p.changes)&&p.changes.length){
      const changed=el('details','plan-changes');changed.append(el('summary','','Auras omplaneringar och skälen'));
      for(const change of p.changes.slice(-6).reverse())changed.append(el('p','',change?.reason||'Ingen orsak finns sparad.'));
      group.append(changed);
    }
    for(const node of nodes.slice(0,25)){
      const item=card(node.title||node.objective||'Steg',node.objective||'',node.statusText||node.status||'Okänt');
      if(node.failure)item.append(el('p','',node.failure));
      if(Array.isArray(node.evidenceRefs)&&node.evidenceRefs.length){
        const proof=el('details','evidence');proof.append(el('summary','','Visa kvittoreferenser'));
        for(const ref of node.evidenceRefs.slice(0,12))if(typeof ref==='string')proof.append(el('p','',ref));
        item.append(proof);
      }
      if(!missions&&node.missionId&&!['VERIFIED','SUPERSEDED','CANCELLED','DONE','FAILED'].includes(node.status))
        controls(item,operatorActions(node.missionId,{steer:true,cancel:true}));
      group.append(item);
    }parent.append(group);
  }
}
let taskPoll=null,taskSnapshotHost=null,taskSnapshotKey=null;
const taskBuckets=[['working','Pågår'],['queued','I kö'],['waiting','Väntar'],['history','Avslutade']];
function renderTasks(snapshot){
  const area=$('task-list');
  area.replaceChildren();
  if(!snapshot.supported){
    area.append(card('Task Manager kräver nyare Aura på Windows','Den här datorn skickar ännu inte uppdragsloggen. Spelplanen kan fortfarande visa färdiga planer.'));
    return;
  }
  if(snapshot.graphUnavailable)area.append(card('Spelplanen svarar inte','Status och stopp nedan kommer från Windows uppdragslogg.'));
  if(!snapshot.total){
    area.append(card('Inga uppdrag i den senaste historiken','Starta ett uppdrag i Aura-chatten.'));
    return;
  }
  for(const [key,label] of taskBuckets){
    const rows=snapshot.buckets[key];
    const section=el('section','task-lane');
    section.append(el('h3','',label+' · '+rows.length));
    for(const m of rows){
      const stage=m.cancelRequested?'Stopp begärt':m.paused?'Pausat':phaseLabels[m.phase]&&m.phase!=='CLOSED'?phaseLabels[m.phase]:missionLabels[m.status];
      const row=card(m.name,m.verifiedActions?('Verifierade verktygsåtgärder: '+m.verifiedActions):'Inget verifierat utförandekvitto.',stage);
      if(m.name!==m.id)row.append(el('small','',m.id));
      controls(row,operatorActions(m.id,m.controls));
      section.append(row);
    }
    area.append(section);
  }
}
function taskStale(message){
  text($('task-sync'),message);
  $('task-list').querySelectorAll('button').forEach(button=>{button.disabled=true;});
  taskSnapshotKey=null;
}
function resetTaskHost(host){
  if(taskSnapshotHost===host)return;
  taskSnapshotHost=host;taskSnapshotKey=null;
  $('task-list').replaceChildren();text($('task-sync'),'Väntar på Windows.');
}
async function refreshTasks(){
  const host=selected;
  resetTaskHost(host);
  if(!host||socket?.readyState!==WebSocket.OPEN){
    taskStale('Frånkopplad. Kontrollerna är pausade tills Windows svarar.');
    return;
  }
  if(taskPoll?.host===host)return taskPoll.promise;
  const poll={host,promise:null};taskPoll=poll;
  poll.promise=(async()=>{
    try{
      const data=await wsSend('GET','/api/aura/plan',undefined,{timeout:9000});
      if(host!==selected||taskPoll!==poll)return;
      const snapshot=taskManagerSnapshot(data);
      const key=JSON.stringify(snapshot);
      if(key!==taskSnapshotKey){renderTasks(snapshot);taskSnapshotKey=key;}
      const stamp=new Intl.DateTimeFormat('sv-SE',{timeStyle:'medium'}).format(new Date());
      text($('task-sync'),'Senast hämtad från Windows: '+stamp);
    }catch(e){
      if(host===selected&&taskPoll===poll)taskStale('Visar senast hämtade uppgifter. Inget nytt svar från Windows.');
    }finally{if(taskPoll===poll)taskPoll=null;}
  })();
  return poll.promise;
}
async function refreshMemory(){
  const data=await wsSend('GET','/api/aura/workbench/local-memory',undefined,{timeout:20000});
  const area=$('memories');area.replaceChildren();
  const entries=(data.entries||[]).slice(0,30);
  if(!entries.length){area.append(card('Inga registrerade minnen','Det lokala minnet saknar sparade kunskapsobjekt just nu.'));return;}
  for(const m of entries){
    const info=card(m.title||m.kind||'Kunskap',m.decisionSummary||'Ingen beslutsmotivering sparad.',
      (m.status||'UNVERIFIED')+' · '+(m.updatedAt||'okänd tid'));
    const evidence=Array.isArray(m.evidenceRefs)?m.evidenceRefs:[];
    if(evidence.length)info.append(el('small','','Evidens: '+evidence.join(', ').slice(0,800)));
    info.append(el('small','','Källa: '+m.source+' · '+m.id));area.append(info);
  }
}
async function refreshDecisions(){
  const data=await wsSend('GET','/api/aura/workbench/approvals',undefined,{timeout:20000});
  const area=$('approvals');area.replaceChildren();
  const approvals=Array.isArray(data.items)?data.items:[];
  if(!approvals.length){area.append(card('Inga väntande beslut','Aura har inte begärt något godkännande.'));return;}
  const names={approve:'Godkänn',reject:'Avvisa',resume:'Återuppta',cancel:'Avbryt',confirm:'Bekräfta'};
  for(const a of approvals.slice(0,25)){
    const latest=a.details?.latestReceipt;
    const receipt=latest ? ' · Verifierat: '+(latest.verified===true?'ja':'nej')+
      (latest.outcomeUnknown?' · Resultat osäkert':'') : '';
    const pane=card(a.title||a.id,a.reason||'Kontrollera detta beslut i Windows.',
      (a.risk||'UNKNOWN')+' · '+(a.kind||'Operatörsbeslut')+receipt);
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
    String(a.reason||'').slice(0,700)+'\n\nGenomför detta beslut på Windows-datorn?'))return;
  try{
    await wsSend('POST','/api/aura/workbench/approvals/'+encodeURIComponent(a.id)+'/decision',{
      decision:choice,note:'Beslut fattat av operatören i JACO Link Android',
    });error('');await refreshDecisions();
  }catch(e){error('Beslutet kunde inte bekräftas. Kontrollera Windows: '+e.message);}
}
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
  if(view==='tasks')return refreshTasks();
  if(view==='memory')return refreshMemory();
  if(view==='decisions')return refreshDecisions();
}
async function initialize(){
  try{
    const me=await api('/me');
    text($('pcstate'),'Inloggad som '+me.email);
    show('login',false);show('signout',true);connect();await getHosts();
  }catch(e){
    show('login',true);show('signout',false);show('workspace',false);show('pair',false);
    state('Inloggning krävs','Logga in med ditt JACO-konto.');
  }
}
document.querySelectorAll('[data-view]').forEach(btn=>btn.addEventListener('click',()=>selectView(btn.dataset.view)));
$('revoke').addEventListener('click',async()=>{
  if(!selected)return;
  if(!confirm('Återkalla Windows-datorns tillgång till JACO Link? Den måste parkopplas igen.'))return;
  try{
    await api('/revoke',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({deviceId:selected})});
    selected=null;chatAvatar.clear();error('');await getHosts();
  }catch(e){error('Återkallandet kunde inte bekräftas: '+e.message);}
});
$('signout').addEventListener('click',()=>{
  // Ends only this browser's site session. Paired computers stay paired; use Ta bort to revoke one.
  $('signout').disabled=true;socket?.close();
  fetch('/auth/logout',{method:'POST',credentials:'same-origin'}).finally(()=>location.reload());
});
$('retry').addEventListener('click',()=>{if(socket?.readyState!==1)connect();void getHosts();});
$('host').addEventListener('change',event=>{selected=event.target.value;chatAvatar.clear();void refreshIdentity();void refresh(activeView);});
$('send').addEventListener('click',()=>void sendChat());
$('question').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();void sendChat();}});
$('start').addEventListener('click',()=>void startGoal());
window.addEventListener('online',()=>{connect();void getHosts();});
$('task-refresh').addEventListener('click',()=>void refreshTasks());
setInterval(()=>{if(activeView==='tasks'&&document.visibilityState==='visible')void refreshTasks();},5000);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){connect();void getHosts();}});
setInterval(()=>{if(document.visibilityState==='visible'&&online)void getHosts();},30000);
void initialize();
