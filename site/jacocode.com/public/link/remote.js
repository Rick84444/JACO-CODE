import { desktop } from './windows.mjs';
import { mountGauges } from './gauges.mjs';
import '/link/aura-button.mjs';
import { translator, translatePage, toolWords } from './words.mjs';
import { renderMessage, renderChange } from './message-view.mjs';
import { createWorkTerminal } from './work-terminal.mjs';
import { createScreenTerminal } from './screen-terminal.mjs';
import { localConsole } from './local-tools.mjs';
import { runtimeIdentityLabel } from './runtime-identity.js';
import { createCall, callSupported } from './call.js';
import { approvalChainText, projectApprovalOutcome, buildLinkDecisionBody, sanitizeApprovalText, approvalTimestampText, projectDesktopStart, desktopStartText, DESKTOP_START_URL, START_TIMEOUT_MS } from './start-state.mjs';
import { planEvidence, latestPlanEvidence, workspaceReceiptText, planTree, missionControls, workOverview } from './gameboard-evidence.mjs';
// JACO Remote: browser transport only. No secrets, plans or memory are
// stored in the cloud or in localStorage. Cloud transport is TLS, not E2EE.
const $=id=>document.getElementById(id);
const t=translator(navigator.language);
translatePage(document,navigator.language);
const wsUrl=new URL('/link/ws?role=phone',location.href);
wsUrl.protocol=location.protocol==='https:'?'wss:':'ws:';
let preferred=null;
let socket=null,hosts=[],selected=null,online=false,chatBusy=false,goalBusy=false,chatRefreshGen=0,reconnectTimer=null,activeView='core';
let verifiedHost=null,signingOut=false;
// Unsent text stays only in this tab, keyed to its intended computer.
const deviceDrafts=new Map();
const platform=(navigator.userAgentData?.platform||navigator.platform||'')+' '+navigator.userAgent;
const localWindows=/Win/i.test(platform)&&!/Phone|Android/i.test(platform);
let startPressedAt=null,startTimer=null,hostsReadable=false,identityError='';
function offlineDraft(){
  if(signingOut)return '';
  return selected ? $('question').value : (preferred ? deviceDrafts.get(preferred)?.value || '' : '');
}
async function copyOfflineDraft(){
  const value=offlineDraft();
  if(!value)return;
  const button=$('copyOfflineDraft');button.disabled=true;
  try{
    await navigator.clipboard.writeText(value);
    text($('draftCopyStatus'),t('Unsent text copied.'));
  }catch{
    text($('draftCopyStatus'),t('Could not copy. The unsent text is still in this tab.'));
  }finally{button.disabled=false;}
}
function renderLinkStart(){
  show('offlineDraft',Boolean(offlineDraft()));
  const projection=projectDesktopStart({hosts:hostsReadable?hosts:null,windows:localWindows,startPressedAt});
  const button=$('linkStartButton');
  button.textContent=t(localWindows?'Connect / start JACO':'Retry connection');
  text($('linkStartStatus'),identityError&&!startPressedAt?identityError:desktopStartText(projection,navigator.language));
}
function startLink(){
  if(!localWindows){identityError='';connect();void getHosts().then(()=>{if(selected)void refreshIdentity();});return;}
  startPressedAt=Date.now();renderLinkStart();
  clearTimeout(startTimer);
  startTimer=setTimeout(renderLinkStart,START_TIMEOUT_MS);
  location.href=DESKTOP_START_URL;
}
let identityInFlight=null;
const pending=new Map();
var tel={calls:[],ok:0,fail:0,events:[]};
const LIMIT=80;
const views=['core','call','chats','ide','plan','memory','decisions'];
let desktopPreview=null;
function text(el,value){if(el)el.textContent=String(value??'');return el;}
function el(tag,css='',value=''){const n=document.createElement(tag);if(css)n.className=css;if(value!==undefined&&value!==null)n.textContent=String(value);return n;}
function show(id,on){$(id).hidden=!on;}
function error(message){const value=String(message||'');show('error',Boolean(value));text($('error'),value);}
function state(label,details){$('state').dataset.connected=String(label==='Connected');if($('state').dataset.label!==label&&typeof logEvent==='function')logEvent(/No computer|Reconnect|required/.test(label)?'bad':'ok',label);$('state').dataset.label=label;text($('state'),t(label));if(details!==undefined)text($('pcstate'),details);$('pcstate').hidden=label!=='Connected';$('runtimeIdentity').hidden=label!=='Connected';}
async function api(route,options={}){
  const response=await fetch('/link/v1'+route,{credentials:'same-origin',cache:'no-store',redirect:'error',...options});
  const result=await response.json().catch(()=>({error:'INVALID_SERVER_RESPONSE'}));
  if(!response.ok)throw Error(result.error||'HTTP_'+response.status);
  return result;
}
function wsSend(method,path,body=undefined,{timeout=95000,onProgress=null}={}){
  if(signingOut||!socket||socket.readyState!==WebSocket.OPEN||!selected)
    return Promise.reject(Error('PC_OFFLINE'));
  if(pending.size>LIMIT)return Promise.reject(Error('REMOTE_BUSY'));
  const id=crypto.randomUUID(),started=performance.now();
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{pending.delete(id);reject(Error(method==='POST'?'OUTCOME_UNKNOWN_CHECK_PC':'REQUEST_TIMEOUT'));},timeout);
    pending.set(id,{resolve,reject,timer,onProgress});
    try{socket.send(JSON.stringify({type:'rpc',id,target:selected,method,path,...(body!==undefined?{body}:{})}));}
    catch(cause){clearTimeout(timer);pending.delete(id);reject(cause);}
  }).then(v=>{telemetry(true,started,path);return v;},e=>{telemetry(false,started,path);throw e;});
}
function clearPending(){
  for(const [id,request] of pending){clearTimeout(request.timer);request.reject(Error('CONNECTION_LOST_RESULT_UNKNOWN'));pending.delete(id);}
}
// The same terminal as on the computer. It costs one call a minute, and only while it is open.
const screenTerminal=createScreenTerminal(document,{t,into:$('screenTerm'),ask:()=>wsSend('GET','/api/aura/work/screen',undefined,{timeout:15000})});
let hostRequest=0;
async function getHosts(){
  if(signingOut)return;
  const request=++hostRequest;
  try{
    const response=await api('/hosts');
    if(signingOut||request!==hostRequest)return;
    hosts=(response.hosts||[]).filter(h=>h?.deviceId).slice(0,30);
    hostsReadable=true;
    const active=hosts.filter(h=>h.online);
    if(!active.some(h=>h.deviceId===selected)){
      if(selected)preferred=selected;
      const back=active.find(h=>h.deviceId===preferred);
      changeDevice(back?.deviceId||(!preferred&&active.length===1?active[0].deviceId:null));
    }
    const picker=$('host');picker.replaceChildren();
    for(const h of hosts){const option=el('option','',(h.label||'Windows PC')+' · '+h.deviceId.slice(0,8)+(h.online?' · online':' · offline'));option.value=h.deviceId;option.disabled=!h.online;picker.append(option);}
    if(!selected&&active.length){
      const choice=el('option','',t('Choose a computer'));choice.value='';choice.disabled=true;picker.prepend(choice);picker.value='';
    }
    picker.hidden=!active.length||(hosts.length<2&&Boolean(selected)); // nothing to choose while every computer is off
    $('revoke').hidden=!selected;
    if(selected)picker.value=selected;
    show('pair',verifiedHost!==selected||!selected);show('workspace',Boolean(verifiedHost&&verifiedHost===selected&&socket?.readyState===WebSocket.OPEN));drawChats();void refreshWake();renderLinkStart();
    state(selected&&socket?.readyState===WebSocket.OPEN&&verifiedHost===selected?'Connected':selected&&socket?.readyState===WebSocket.OPEN?'Checking computer…':selected?'Computer not responding':active.length?'Choose a computer':'Computer not responding',
      selected?(hosts.find(h=>h.deviceId===selected)?.label||'Windows PC'):active.length?'Select a computer.':'');
    if(!selected || socket?.readyState!==WebSocket.OPEN)text($('runtimeIdentity'),'Runtime not connected');
    else if($('runtimeIdentity').textContent==='Runtime not connected')text($('runtimeIdentity'),'Runtime not read yet');
    drawCore();
  }catch(e){if(signingOut||request!==hostRequest)return;hostsReadable=false;verifiedHost=null;show('pair',true);show('workspace',false);state('Computer not responding','');renderLinkStart();text($('linkStartStatus'),'Could not read computers: '+e.message+'. Retry connection.');error('Could not read computers: '+e.message);}
}
async function refreshIdentity(){
  const hostAtStart=selected;
  if(!hostAtStart || socket?.readyState!==WebSocket.OPEN) {
    text($('runtimeIdentity'),'Runtime not connected');
    return;
  }
  if(identityInFlight===hostAtStart)return;
  identityInFlight=hostAtStart;
  text($('runtimeIdentity'),'Checking runtime version…');
  try {
    const data=await wsSend('GET','/api/runtime/identity',undefined,{timeout:15000});
    if(selected!==hostAtStart||socket?.readyState!==WebSocket.OPEN)return; // never attribute an old reply to another computer
    const identity=runtimeIdentityLabel(data);
    text($('runtimeIdentity'),identity);text($('buildInfo'),identity);
    verifiedHost=identity.startsWith('v')?hostAtStart:null;
    screenTerminal.computer(pcName(),Boolean(verifiedHost));
    if(verifiedHost){identityError='';startPressedAt=null;clearTimeout(startTimer);show('pair',false);show('workspace',true);useSavedExample();}
    else {identityError='Runtime identity was not verified. Retry connection or start JACO on Windows.';show('pair',true);show('workspace',false);renderLinkStart();}
    state(verifiedHost?'Connected':'Runtime identity not verified',hostAtStart?(hosts.find(h=>h.deviceId===hostAtStart)?.label||'Windows PC'):'');
  } catch(e) {
    if(selected===hostAtStart){verifiedHost=null;identityError='Runtime identity check failed: '+e.message+'. Retry connection or start JACO on Windows.';text($('runtimeIdentity'),'Runtime identity not verified');state('Computer not responding','');show('pair',true);show('workspace',false);renderLinkStart();}
  } finally {if(identityInFlight===hostAtStart)identityInFlight=null;}
}
function connect(){
  if(signingOut)return;
  if(socket && [0,1].includes(socket.readyState))return;
  clearTimeout(reconnectTimer);
  socket=new WebSocket(wsUrl);
  socket.addEventListener('open',()=>{if(signingOut)return;online=true;error('');void getHosts().then(()=>{if(selected&&verifiedHost!==selected)void refreshIdentity();});});
  socket.addEventListener('message',event=>{
    if(signingOut)return;
    let msg;try{msg=JSON.parse(event.data);}catch{return;}
    if(msg.type==='rpc_result'&&pending.has(msg.id)){
      const item=pending.get(msg.id);pending.delete(msg.id);clearTimeout(item.timer);
      if(msg.status>=200&&msg.status<300)item.resolve(msg.body);
      else{if(msg.body?.error==='QUOTA_EXCEEDED')void refreshBilling();item.reject(Error(msg.body?.message||(msg.body?.error?msg.body.error+(msg.body.reason?': '+msg.body.reason:''):'REMOTE_HTTP_'+msg.status)));}
    }else if(msg.type==='rpc_progress')pending.get(msg.id)?.onProgress?.(Array.isArray(msg.steps)?msg.steps:[]);
    // The computer has a new decision for the person: read it once, only for the computer that is shown.
    else if(msg.type==='decision_needed'){if(msg.deviceId===selected&&verifiedHost===selected)void refreshDecisions();}
    else if(msg.type==='work'){if(msg.deviceId===selected&&verifiedHost===selected&&Array.isArray(msg.items))showWork(msg.items);}
    else if(msg.type==='screen'){if(msg.deviceId===selected&&verifiedHost===selected)screenTerminal.rows(msg.rows);}
    else if(msg.type==='wake_result')wakeResult(msg);
    else if(msg.type==='error')error('JACO Link: '+msg.error);
  });
  socket.addEventListener('close',()=>{
    if(signingOut)return;
    desktopPreview?.clear();online=false;verifiedHost=null;identityError='';text($('buildInfo'),'Disconnected');state('Computer not responding','');
    show('pair',true);show('workspace',false);
    renderLinkStart();
    for(const run of runs.values())run.leave();
    screenTerminal.computer(pcName(),false);
    text($('runtimeIdentity'),'Runtime status out of date – the computer is not connected');
    clearPending();resetReadViews();reconnectTimer=setTimeout(connect,5000);
  });
  socket.addEventListener('error',()=>{if(signingOut)return;error('The connection dropped. JACO is trying to reconnect.');});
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
function insertMessage(role,content){if(typeof logEvent==='function')logEvent('ok',(role==='operator'?'You: ':'Aura: ')+content);
  const node=el('article','msg '+role);
  node.append(el('small','',t(role==='operator'?'You':'Aura')),renderMessage(document,content,{copyLabel:t('Copy'),copiedLabel:t('Copied'),copy:value=>navigator.clipboard.writeText(value)}));
  $('messages').append(node);
  while($('messages').children.length>60)$('messages').firstChild.remove();
  showTalk();
  return node;
}
function showTalk(){
  const any=$('messages').children.length>0||!$('talkApprovals').hidden;
  $('talkEmpty').hidden=any;
  const scroll=$('messages').parentElement,page=$('core');scroll.scrollTop=scroll.scrollHeight;
  page.scrollTop=Math.max(0,scroll.parentElement.offsetHeight-page.clientHeight); // on a phone the whole page scrolls
}
// One line says Aura is still working, with the real time. The terminal below it opens when the computer reports a tool.
const terminal=title=>createWorkTerminal(document,{title,words:name=>t(toolWords(name)),t});
const pcName=()=>String(hosts.find(h=>h.deviceId===selected)?.label||'pc').slice(0,24);
function workingLine(){
  const node=el('p','working'),started=Date.now(),term=terminal('aura@'+pcName());
  const draw=()=>{node.textContent=t('Aura is working… {s} s',{s:Math.floor((Date.now()-started)/1000)});};
  draw();$('messages').append(node);showTalk();
  const timer=setInterval(draw,1000);
  // An older JACO sends no steps, and then only the time is shown.
  const steps=rows=>{if(rows.length&&!term.node.isConnected)node.before(term.node);term.sync(rows);showTalk();};
  return {steps,end(receipts=null){
    clearInterval(timer);node.remove();
    if(receipts?.length){if(!term.node.isConnected)$('messages').append(term.node);term.receipts(receipts);}
    term.leave();
  }};
}
// Missions work by themselves. Those started here speak in the conversation: Aura's own words, then the terminal, then what
// the receipt proves. Other work on the computer is shown beside the conversation, so it never talks over the person.
let ours=new Set(),runs=new Map();
try{ours=new Set(JSON.parse(sessionStorage.getItem('jaco.link.missions')||'[]').slice(-20));}catch{/* a new tab starts empty */}
function rememberMission(ids){for(const id of ids)if(typeof id==='string'&&id)ours.add(id);try{sessionStorage.setItem('jaco.link.missions',JSON.stringify([...ours].slice(-20)));}catch{/* only this page then */}}
function showWork(items){
  for(const item of items){
    const mine=ours.has(item.mission)||ours.has(item.graph);
    let run=runs.get(item.mission);
    if(item.kind==='start'){
      // New words start a new terminal; a step without words continues in the one that is there.
      if(mine&&item.say){run?.leave();insertMessage('aura',item.say);run=null;}
      if(!run){
        run=terminal((mine?'aura@':'')+pcName()+' · '+item.mission.slice(-8));runs.set(item.mission,run);
        if(runs.size>30)runs.delete(runs.keys().next().value);
        if(mine)$('messages').append(run.node);else{$('nowTerminals').prepend(run.node);while($('nowTerminals').children.length>3)$('nowTerminals').lastChild.remove();}
      }
      run.start(item.tool,item.target||'');
    }else if(item.kind==='result'){
      if(!run){run=terminal(pcName()+' · '+item.mission.slice(-8));runs.set(item.mission,run);(mine?$('messages'):$('nowTerminals')).append(run.node);}
      run.end(item.tool,item.state,item.exitCode);
    }else if(mine){
      run?.leave();
      if(item.kind==='answer')insertMessage('aura',item.say||t('Aura says the work is done. It is being checked.'));
      else if(item.kind==='check')$('messages').append(el('p','proof '+item.state,t(item.state==='verified'?'Checked: the answer matches what was proven on the computer.':'Checked: not everything in the answer is proven. Look at the work before you rely on it.')));
      else if(item.kind==='stopped')$('messages').append(el('p','proof unverified',t('The work stopped: ')+(item.say||'')));
    }
    if(mine)showTalk();
  }
}
// Reading the history costs a call to the computer, so it happens when the person asks for it.
async function refreshChat(){
  const host=selected,gen=chatRefreshGen;
  const data=await wsSend('GET','/api/aura/chat/session',undefined,{timeout:20000});
  if(host!==selected||gen!==chatRefreshGen||chatBusy||goalBusy)return;
  const messages=Array.isArray(data.messages)?data.messages.slice(-40):[];
  $('messages').replaceChildren();
  for(const row of messages) if(['user','assistant'].includes(row.role))insertMessage(row.role==='user'?'operator':'aura',row.content||'');
  if(!$('messages').children.length)text($('talkHistory'),t('No earlier messages on this computer.'));
}
// An answer only reads. If the person wanted it done, one press moves the same words to a mission; they still start it.
function offerMission(node,question){
  for(const old of document.querySelectorAll('.do-it'))old.remove();
  const button=el('button','link-btn do-it',t('Let Aura do this on the computer'));button.type='button';
  button.addEventListener('click',()=>{const box=$('question');box.value=question;setMode('mission');fitComposer();box.focus();});
  node.append(button);
}
function canSend(){return Boolean(selected&&socket?.readyState===WebSocket.OPEN&&pending.size<=LIMIT);}
async function sendChat(){
  const composer=$('question'), question=composer.value.trim();
  if(!question||chatBusy)return;
  if(!canSend()){error(t('Not sent: the computer is not connected. Your text is still in the box.'));return;}
  const hostAtStart=selected;
  chatRefreshGen++;chatBusy=true;$('send').disabled=true;composer.value='';fitComposer();insertMessage('operator',question);
  const working=workingLine();
  try{
    const response=await wsSend('POST','/api/aura/chat',{
      message:question,interactionMode:'question',selectedProvider:'seer',
      connectedSession:{id:crypto.randomUUID(),source:'JACO Link Android'},
      messagesHistory:[],ragContext:[],
    },{timeout:275000,onProgress:working.steps});
    const receipts=Array.isArray(response.toolReceipts)?response.toolReceipts.slice(0,12):[];
    working.end(receipts.filter(r=>typeof r?.name==='string').map(r=>({name:r.name.slice(0,50),state:r.outcomeUnknown?'unknown':r.ok?'ok':'failed'})));
    if(selected!==hostAtStart)return;
    const node=insertMessage('aura',response.reply||response.text||t('Aura gave no answer.'));
    offerMission(node,question);showTalk();
  }catch(e){if(selected===hostAtStart)error(t('The message could not be confirmed: ')+e.message);}
  finally{working.end();chatBusy=false;$('send').disabled=false;}
}
async function startGoal(){
  const composer=$('question'), goal=composer.value.trim();
  if(!goal||goalBusy)return;
  if(!canSend()){error(t('Not sent: the computer is not connected. Your text is still in the box.'));return;}
  if(!confirm(t('Start the mission in the background on your Windows computer within the existing mandate?')))return;
  const hostAtStart=selected;
  chatRefreshGen++;goalBusy=true;$('start').disabled=true;composer.value='';setMode('ask');fitComposer();
  insertMessage('operator',t('Mission: ')+goal);
  try{
    const r=await wsSend('POST','/api/aura/workbench/start-goal',{
      goal,executionMode:'autonomous',toolHint:null,
    },{timeout:95000});
    const id=r.goal?.id||r.mission?.id;
    if(!id)throw Error('MISSION_ID_MISSING');
    rememberMission([r.goalId,r.goal?.id,r.mission?.id]);
    if(selected===hostAtStart){
      insertMessage('aura',t('Mission received: {id}. It is not confirmed as running yet. Follow it under Work.',{id}));
      void refreshCore();
    }
  }catch(e){if(selected===hostAtStart)error(t('Registration could not be confirmed. Check Work before sending the mission again: ')+e.message);}
  finally{goalBusy=false;$('start').disabled=false;}
}
// The box grows with the text, up to a third of the screen.
// The main button follows what the text is for: an answer, or work that changes something.
function setMode(mode){
  const mission=mode==='mission';
  document.querySelector('.composer').dataset.mode=mode;
  $('start').className=mission?'send':'secondary';$('send').className=mission?'secondary':'send';
  text($('composerHint'),t(mission?'This changes something on the computer, so it runs as a mission. Press Start mission.':'Send: Aura answers and only reads. Mission: Aura does the job on the computer.'));
}
function fitComposer(){if(!$('question').value)setMode('ask');const c=$('question');c.style.height='auto';c.style.height=Math.min(c.scrollHeight,Math.round(innerHeight/3))+'px';}
async function refreshPlan(){
  const target=selected;
  text($('plan-status'),t('Reading plan…'));
  // The plan is the page; the other two only add to it, so a computer that cannot answer them still shows its work.
  const [planRead,overviewRead,approvalsRead]=await Promise.allSettled([
    wsSend('GET','/api/aura/plan',undefined,{timeout:25000}),
    wsSend('GET','/api/aura/workbench/link/overview',undefined,{timeout:25000}),
    wsSend('GET','/api/aura/workbench/approvals',undefined,{timeout:20000})]);
  if(selected!==target)return;
  if(planRead.status==='rejected'){text($('plan-status'),t('Plan not refreshed: ')+planRead.reason.message);return;}
  const data=planRead.value;
  const overview=overviewRead.status==='fulfilled'&&overviewRead.value?.schema==='jaco.link-overview/v1'?overviewRead.value:null;
  const approvals=approvalsRead.status==='fulfilled'&&Array.isArray(approvalsRead.value?.items)?approvalsRead.value.items:null;
  const parent=$('plans');parent.replaceChildren();
  drawWorkOverview(parent,workOverview({plans:Array.isArray(data?.plans)&&data.degraded!==true?data.plans:null,approvals,overview}),overview);
  if(!Array.isArray(data?.plans)){text($('plan-status'),t('The computer did not return a readable plan.'));return;}
  const plans=data.plans.slice(0,10);
  text($('plan-status'),t(data.degraded===true?'Plan is unavailable on the computer right now.':data.truncated===true?'Showing a partial plan from the computer.':'Plan read from the computer.'));
  const missions=new Map((overview?.missions||[]).map(m=>[m.id,m]));
  const shown=new Set();
  if(!plans.length&&data.degraded!==true)parent.append(card(t('No current plans'),t('Aura shows the plan here once a mission exists.')));
  for(const p of plans){
    const nodes=Array.isArray(p.nodes)?p.nodes:[];
    const group=card(p.mainGoal||p.goal||p.title||'Plan',p.objective||'',String(p.id||p.graphId||''));
    if(p.pickup?.cause==='WAITING_PLANNING_RECOVERY')group.append(el('p','proof-detail',t('Planning recovery')+' · '+String(p.pickup.next||'')));
    const latest=latestPlanEvidence(nodes);
    if(latest)group.append(el('p','proof-detail',t('Latest verification in this snapshot: ')+(latest.node.title||latest.node.key||t('Step'))+' · '+latest.refs.join(', ')));
    const omitted=Math.max(0,nodes.length-STEP_LIMIT)+(Number(p.nodesNotShown)||0);
    if(omitted)group.append(el('small','',t('{n} more steps not shown.',{n:omitted})));
    for(const id of new Set(nodes.map(n=>n.missionId).filter(Boolean))){
      const mission=missions.get(id);
      if(mission){shown.add(id);group.append(missionCard(mission));}
    }
    const branch=(rows,list)=>{
      for(const {node,repeat,children} of rows){
        const li=el('li');
        if(repeat)li.append(el('small','',t('Also needs: ')+(node.title||node.objective||t('Step'))));
        else{
          const proof=planEvidence(node);
          const item=card(node.title||node.objective||'Step',node.objective||'',t(proof.label));
          if(proof.refs.length)item.append(el('p','proof-detail',t(proof.verified?'Verification references: ':'Reported references: ')+proof.refs.join(', ')));
          if(node.blocker)item.append(el('p','proof-detail',String(node.blocker)));
          // A computer without the overview cannot say which state a mission is in: keep the two actions it always had.
          if(node.missionId&&!overview)controls(item,[steerAction(node.missionId),stopAction(node.missionId)]);
          li.append(item);
          if(children.length){const sub=el('ul','plan-tree');branch(children,sub);li.append(sub);}
        }
        list.append(li);
      }
    };
    const tree=el('ul','plan-tree');
    branch(planTree({nodes:nodes.slice(0,STEP_LIMIT)}),tree);
    group.append(tree);
    parent.append(group);
  }
  // A live mission without a shown plan can still be paused or stopped.
  for(const mission of missions.values())if(!shown.has(mission.id))parent.append(missionCard(mission));
}
const STEP_LIMIT=60;
async function missionCall(id,action,body,failed){
  try{await wsSend('POST','/api/aura/workbench/missions/'+linkPathId(id)+'/'+action,body);await refreshPlan();}
  catch(e){error(t(failed)+e.message);}
}
function steerAction(id){return {label:t('Change direction'),run:async()=>{const instruction=prompt(t('Instruction for Aura about this mission:'));if(!instruction?.trim())return;
  await missionCall(id,'steer',{instruction:instruction.trim(),requestId:crypto.randomUUID()},'The change could not be confirmed: ');}};}
function stopAction(id){return {label:t('Stop'),danger:true,run:async()=>{if(!confirm(t('Request stop of mission {id}?',{id})))return;
  await missionCall(id,'cancel',{},'The stop could not be confirmed. Check Windows: ');}};}
function missionCard(mission){
  const can=missionControls(mission);
  const item=card(mission.goal||t('Mission'),'',t('Mission')+' · '+t(can.state));
  if(can.state==='waiting'&&mission.planningDeferral?.code)item.append(el('p','proof-detail',t('Planning recovery')+' · '+mission.planningDeferral.code));
  const actions=[
    ...(can.pause?[{label:t('Pause'),run:()=>missionCall(mission.id,'pause',{},'The pause could not be confirmed: ')}]:[]),
    ...(can.resume?[{label:t('Resume'),run:()=>missionCall(mission.id,'resume',{},'The mission could not be confirmed resumed: ')}]:[]),
    ...(can.steer?[steerAction(mission.id)]:[]),
    ...(can.stop?[stopAction(mission.id)]:[])];
  if(actions.length)controls(item,actions);
  return item;
}
function drawWorkOverview(parent,view,overview){
  const section=(title,lines)=>{const box=card(title,lines[0]||'');for(const line of lines.slice(1))box.append(el('p','',line));return box;};
  const unread=t('Cannot be read right now.');
  const {goal,team,waiting,money}=view;
  const box=el('div','work-overview');
  box.append(
    section(t('The goal'),!goal.read?[unread]:!goal.text?[t('No goal yet. Give Aura a goal in the chat.')]:[goal.text,...(goal.total?[t('{done} of {total} steps done and checked',{done:goal.verified,total:goal.total})]:[])]),
    section(t('The team is doing'),[...team.rows.slice(0,4).map(r=>r.who+': '+r.what),...(team.paused?[t('The team is paused.')]:[]),...(!team.read?[unread]:!team.rows.length?[t('Nobody is working right now.')]:[])]),
    section(t('Waiting for you')+(waiting.items.length?' ('+waiting.items.length+')':''),[...waiting.items.slice(0,3),...(!waiting.read?[t('The list may be incomplete right now.')]:!waiting.items.length?[t('Nothing is waiting for you.')]:[])]),
    section(t('Money in'),[(money.atLeast?t('At least')+' ':'')+(money.value==='Unknown'?t('Unknown'):money.value),t(money.note)]));
  parent.append(box);
  if(waiting.items.length)controls(box.children[2],[{label:t('Approve or decline'),run:()=>selectView('decisions')}]);
  if(!overview)parent.append(el('p','proof-detail',t('Update JACO on the computer to see team, money and pause here.')));
}
async function lookupReceipt(event){
  event.preventDefault();
  const id=$('receipt-id').value.trim(), button=$('read-receipt'), status=$('receipt-status');
  if(button.disabled || !/^action-[0-9]{10,16}-[a-f0-9]{8}$/.test(id))return;
  const target=selected;
  button.disabled=true;text(status,'Reading receipt…');
  try {
    const data=await wsSend('POST','/api/aura/workbench/link/workspace/status',{actionId:id},{timeout:20000});
    if(selected===target)text(status,workspaceReceiptText(id,data));
  }catch(e){if(selected===target)text(status,'Receipt not read: '+e.message);}
  finally{button.disabled=false;}
}
async function refreshMemory(){
  const data=await wsSend('GET','/api/aura/workbench/local-memory',undefined,{timeout:20000});
  const area=$('memories');area.replaceChildren();
  const entries=(data.entries||[]).slice(0,30);
  if(!entries.length){area.append(card(t('No saved memories'),t('The local memory has no saved knowledge items right now.')));return;}
  for(const m of entries){
    const info=card(m.title||m.kind||'Knowledge',m.decisionSummary||'No decision rationale saved.',
      (m.status||'UNVERIFIED')+' · '+(m.updatedAt||'unknown time'));
    const evidence=Array.isArray(m.evidenceRefs)?m.evidenceRefs:[];
    if(evidence.length)info.append(el('small','','Evidence: '+evidence.join(', ').slice(0,800)));
    info.append(el('small','','Source: '+m.source+' · '+m.id));area.append(info);
  }
}
// JACO-LINK/1 refuses any path containing '%', so ids are sent raw after the same check the protocol applies.
// Encoding would turn "mission:abc" into "mission%3Aabc" and every phone decision would fail as REMOTE_CALL_NOT_PERMITTED.
function linkPathId(id){
  const value=String(id??'');
  if(!/^[A-Za-z0-9_.:-]{1,120}$/.test(value))throw new Error('INVALID_ID');
  return value;
}
// A scoped mandate is owned by Desktop. Link has no blanket auto-approve.
const decisionBusy=new Set();
let freshApprovalsFor=null, approvalReadGeneration=0;
async function refreshDecisions(){
  const target=selected, read=++approvalReadGeneration;
  freshApprovalsFor=null;
  for(const button of document.querySelectorAll('#approvals button,#talkApprovals button'))button.disabled=true;
  text($('approvals-status'),t('Reading approvals…'));
  let data;
  try { data=await wsSend('GET','/api/aura/workbench/approvals',undefined,{timeout:20000}); }
  catch(e){if(selected===target&&read===approvalReadGeneration)text($('approvals-status'),t('Approvals not refreshed: ')+e.message);return;}
  if(selected!==target||read!==approvalReadGeneration)return;
  if(!Array.isArray(data?.items)){$('approvals').replaceChildren();text($('approvals-status'),t('The computer did not return an approvals list.'));return;}
  showApprovals(data.items,target);
}
// The same decisions are shown under Approvals and in the conversation, with the same buttons and the same checks.
function showApprovals(approvals,target){
  freshApprovalsFor=target;
  core.approvals={items:approvals};drawNow();
  const area=$('approvals'),talk=$('talkApprovals');area.replaceChildren();talk.replaceChildren();
  talk.hidden=!approvals.length;
  text($('approvals-status'),t('Approvals read from the computer.'));
  if(!approvals.length){area.append(card(t('No pending decisions'),t('Aura has not asked for any approval.')));return;}
  const names={approve:'Approve',reject:'Reject',resume:'Resume',cancel:'Cancel',confirm:'Confirm'};
  const approvalCard=a=>{
    const latest=a.details?.latestReceipt;
    const receipt=latest ? t(latest.verified===true?' · Verified: yes':' · Verified: no')+
      (latest.outcomeUnknown?t(' · Outcome uncertain'):'') : '';
    const pane=card(sanitizeApprovalText(a.title)||a.id,sanitizeApprovalText(a.reason)||t('Check this decision in Windows.'),
      t(a.risk||'UNKNOWN')+' · '+(a.kind||t('Operator decision'))+' · '+approvalTimestampText(a,navigator.language||'en')+receipt);
    const choices=(Array.isArray(a.actions)?a.actions:[]).filter(action=>names[action]);
    if(choices.length)controls(pane,choices.map(action=>({
      label:t(names[action]),danger:['reject','cancel'].includes(action),
      run:async()=>decision(a,action),
    })));
    const change=a.details?.change;
    if(change)pane.querySelector('.actions')?.before(renderChange(document,change,t));
    return pane;
  };
  for(const a of approvals.slice(0,25))area.append(approvalCard(a));
  for(const a of approvals.slice(0,3))talk.append(approvalCard(a));
  if(approvals.length>3){const all=el('button','link-btn',t('See all {n}',{n:approvals.length}));all.type='button';all.addEventListener('click',()=>selectView('decisions'));talk.append(all);}
  if(talk.childElementCount)showTalk();
}
async function decision(a,choice){
  const status=(msg)=>{text($('approvals-status'),msg);text($('talkDecision'),msg);};
  if(!selected || freshApprovalsFor!==selected || socket?.readyState!==WebSocket.OPEN || !a?.id || !Array.isArray(a.actions) || !a.actions.includes(choice)){
    // Never silent: a press that cannot be sent says exactly why.
    status('Decision not sent: '+(socket?.readyState!==WebSocket.OPEN?'the computer is not connected. Refresh approvals when it is online.':'the approvals list is stale. Refresh approvals and press again.'));
    return;
  }
  const target=selected, key=JSON.stringify([target,a.id]);
  if(decisionBusy.has(key)){status('Decision already being applied — waiting for the computer receipt.');return;}
  if(!confirm('Decision: '+choice+' · '+(sanitizeApprovalText(a.title)||a.id)+' · Risk: '+(a.risk||'UNKNOWN')+'\n'+
    sanitizeApprovalText(a.reason).slice(0,700)+'\n\nCarry out this decision on the Windows computer?')){
    status('Decision cancelled by you — nothing was sent, nothing was carried out.');
    return;
  }
  decisionBusy.add(key);
  // Show the decision and what the runtime actually confirmed separately.
  const at=Date.now(), lang=navigator.language||'en';
  const chain=$('approval-chain');
  const showChain=(phase,reason=null)=>{ const msg=approvalChainText({phase,decision:choice,at,device:'JACO Link',lang,reason}); if(chain){chain.hidden=false;chain.textContent=msg;} status(msg); };
  showChain('approved-waiting');
  try{
    const response=await wsSend('POST','/api/aura/workbench/approvals/'+linkPathId(a.id)+'/decision',buildLinkDecisionBody(a,choice));
    if(selected!==target)return;
    error('');
    // Disappearing from pending is not proof of applied: a failed execution
    // leaves the list too. Only the runtime outcome counts.
    let still=null;
    try{
      const data=await wsSend('GET','/api/aura/workbench/approvals',undefined,{timeout:20000});
      still=(Array.isArray(data.items)?data.items:[]).some(item=>item.id===a.id);
    }catch{ /* outcome from the decision response still decides */ }
    if(selected!==target)return;
    const outcome=projectApprovalOutcome({response,stillPending:still});
    await refreshDecisions().catch(()=>{});
    if(selected!==target)return;
    // Refresh overwrites the status line; the outcome is shown after it so
    // the press always ends in a visible applied receipt or exact error.
    showChain(outcome.phase,outcome.reason);
    if(outcome.phase==='apply-failed'||outcome.phase==='unknown')error(approvalChainText({phase:outcome.phase,decision:choice,at,device:'JACO Link',lang,reason:outcome.reason}));
  }catch(e){
    if(selected!==target)return;
    const outcome=projectApprovalOutcome({transportError:e});
    showChain(outcome.phase,outcome.reason);
    error(approvalChainText({phase:outcome.phase,decision:choice,at,device:'JACO Link',lang,reason:outcome.reason}));
  }finally{decisionBusy.delete(key);}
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
  if(!('serviceWorker' in navigator)){ $('updateCheck').onclick=refreshIdentity;return; }
  let registration;
  try{registration=await navigator.serviceWorker.register('/link/sw.js',{scope:'/link/',updateViaCache:'none'});}catch{text($('updateState'),'Remote updates unavailable.');$('updateCheck').onclick=refreshIdentity;return;}
  if(!registration){text($('updateState'),'Browser updates unavailable.');$('updateCheck').onclick=refreshIdentity;return;}
  let wasControlled=Boolean(navigator.serviceWorker.controller);
  const ready=()=>{$('applyRemote').hidden=false;text($('updateState'),'New Remote ready. Finish active work before reloading.');};
  navigator.serviceWorker.addEventListener('controllerchange',()=>{if(wasControlled)ready();wasControlled=true;});
  $('updateCheck').onclick=async()=>{
    text($('updateState'),'Checking…');
    try{
      await Promise.all([registration.update(),refreshIdentity()]);
      if(registration.installing||registration.waiting)text($('updateState'),'Updating Remote…');
      else if($('applyRemote').hidden)text($('updateState'),'Remote checked. Windows Setup is installed separately.');
    }catch{text($('updateState'),'Check failed. Reconnect and try again.');}
  };
  $('applyRemote').onclick=()=>{
    if(call?.active||chatBusy||goalBusy||pending.size||$('question').value.trim())return text($('updateState'),'Finish the call, requests or message first.');
    if(confirm(deviceDrafts.size?'Reload Remote? Unsent text for a disconnected computer and open terminal history will be cleared.':'Reload Remote? Open terminal history will be cleared.'))location.reload();
  };
  if(!registration.pushManager||!('PushManager' in window)||!('Notification' in window))return;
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
  $('callReturn').hidden=!on;
  $('callStart').hidden=on;$('callEnd').hidden=!on;$('callMic').hidden=!on;
}
function callStatus(message){text($('callStatus'),message);const b=$('auraCover'),start=$('callStart');const state=/could not|failed|blocked|lost|unavailable|did not/i.test(message)?'error':/listening/i.test(message)?'listening':/speaking|thinking|connected/i.test(message)?'working':/calling|connecting/i.test(message)?'connecting':'idle';b?.setState?.(state,state==='error'?message:'');start?.setState?.(state,state==='error'?message:'');}
function callLog(who,message){
  const node=el('article','msg '+(who==='you'?'operator':'aura'));
  node.append(el('small','',who==='you'?'You':'Aura'),el('div','',message));
  $('callLog').append(node);while($('callLog').children.length>30)$('callLog').firstChild.remove();
  $('callLog').scrollTop=$('callLog').scrollHeight;
}
function setupCall(){
  if(!callSupported()){$('callStart').setState('error','This browser cannot do voice calls. Use Chrome on Android.');callStatus('This browser cannot do voice calls. Use Chrome on Android.');return;}
  $('callReturn').onclick=()=>selectView('call');
  call=createCall({send:(method,path,body)=>wsSend(method,path,body,{timeout:60000}),video:$('callVideo'),log:callLog,status:callStatus,portrait:$('portraitWait'),cover:$('auraCover'),onEnd:callUi});
  $('callStart').addEventListener('aura-press',async()=>{
    callStatus('Calling Aura on your computer…');
    $('callStart').hidden=true;$('callEnd').hidden=false;$('callMic').hidden=false;micOn=true;$('callReturn').hidden=false;text($('callMic'),t('Mute microphone'));
    try{await call.start();}
    catch(e){callStatus('Could not start the call: '+String(e?.message||e?.name||'unknown').slice(0,120));}
    finally{callUi();}
  });
  $('auraCover').addEventListener('aura-press',()=>{if(!call?.active)$('callStart').dispatchEvent(new CustomEvent('aura-press'));});
  $('callEnd').addEventListener('click',()=>void call.hangUp());
  $('callMic').addEventListener('click',()=>{micOn=!micOn;call.mic(micOn);text($('callMic'),t(micOn?'Mute microphone':'Unmute microphone'));});
}
function openFromHash(){const view=location.hash.slice(1).replace(/^chat$/,'core');if(views.includes(view)&&selected)selectView(view);}
window.addEventListener('hashchange',openFromHash);
const mobileChatMedia=matchMedia('(max-width: 520px)');
function setMobileChatFocus(on){
  const expanded=Boolean(on&&mobileChatMedia.matches&&activeView==='core'&&!$('workspace').hidden);
  $('app').classList.toggle('mobile-chat-expanded',expanded);
  if(expanded)requestAnimationFrame(showTalk);
}
$('focusChat').addEventListener('click',()=>{setMobileChatFocus(true);$('backFromChat').focus();});
$('backFromChat').addEventListener('click',()=>{setMobileChatFocus(false);$('focusChat').focus();});
mobileChatMedia.addEventListener('change',()=>{if(!mobileChatMedia.matches)setMobileChatFocus(false);});
function selectView(view){const more=document.querySelector('.nav-more');if(more)more.open=false;if(views.includes(view))desk.open(view);}
function changeDevice(next){
  if(selected===next)return;
  if(selected){
    const value=$('question').value;
    if(value)deviceDrafts.set(selected,{value,mode:document.querySelector('.composer').dataset.mode==='mission'?'mission':'ask'});
    else deviceDrafts.delete(selected);
  }
  const returning=next?deviceDrafts.get(next):null;
  if(next)deviceDrafts.delete(next);
  verifiedHost=null;identityError='';
  desk.reset();clearPending();
  $('updateState').textContent='';
  resetReadViews();
  runs.clear();$('nowTerminals').replaceChildren();
  for(const id of ['messages','memories','callLog','sharedTools'])$(id).replaceChildren();
  chatRefreshGen++;$('question').value=returning?.value||'';setMode(returning?.mode||'ask');fitComposer();showTalk();text($('talkHistory'),t('Show earlier messages'));$('buildInfo').textContent='';
  tel={calls:[],ok:0,fail:0,events:[]};
  selected=next;drawCore();
  if(next&&socket?.readyState===WebSocket.OPEN)void refreshIdentity();
}
async function refresh(view){
  if(view==='chats'){await loadChats();return;}
  if(!selected || socket?.readyState!==WebSocket.OPEN)return;
  if(view==='desktop')return desktopPreview?.refresh();
  if(view==='ide'){
    const host=selected,area=$('sharedTools');
    try{
      const data=await wsSend('GET','/api/aura/workbench/link/connections',undefined,{timeout:15000});
      if(host!==selected)return;
      area.replaceChildren();
      for(const row of (data.connections||[]).slice(0,20)){
        if(typeof row.connection!=='string')continue;
        const b=el('button','',(row.name||row.connection)+' · '+(row.status||'unknown'));
        b.onclick=()=>{if(host===selected)desk.open('terminal','tools '+row.connection);};area.append(b);
      }
      if(!area.children.length)text(area,t('No shared connections yet. The tools below still work.'));
    }catch{if(host===selected)text(area,t('Shared tools unavailable. Check JACO Link on Windows.'));}
    return;
  }
  if(view==='core')return drawCore();
  if(view==='plan')return refreshPlan();
  if(view==='memory')return refreshMemory();
  if(view==='decisions')return refreshDecisions();
}
// Plan and payment. The page only shows the state the account room reports and sends the buyer to Stripe; the paid
// period is added by the verified Stripe webhook, never from here.
function planText(u){
  if(u.plan==='owner')return 'Owner plan: unlimited Link calls, no charge and no payment method required.';
  if(!u.allowed)return u.message;
  if(u.plan==='paid')return `Unlimited calls for ${u.daysLeft} more day${u.daysLeft===1?'':'s'}, until ${new Date(u.paidUntil).toLocaleDateString()}. Up to ${u.maxDevices} computers.`;
  return `${Math.max(0,u.limit-u.used).toLocaleString()} of ${u.limit.toLocaleString()} free calls left. Up to ${u.maxDevices} computers.`;
}
async function refreshBilling(){
  let u;try{u=await api('/usage');}catch{return;}
  text($('planNote'),planText(u));
  if(u.plan==='owner'){show('billingBuy',false);show('billing',false);return;}
  const paidReturn=new URLSearchParams(location.search).get('paid');
  const low=u.plan==='free'&&u.limit-u.used<=Math.ceil(u.limit*0.1);
  const ending=u.plan==='paid'&&u.daysLeft<=3;
  let message=planText(u);
  if(paidReturn==='1')message=u.plan==='paid'?'Thank you, your payment is registered. '+message:'Payment not verified yet. Refresh once Stripe has confirmed it.';
  if(paidReturn==='0')message='You left the checkout page. '+message;
  text($('billingText'),message);
  show('billingBuy',u.checkoutAvailable===true&&(!u.allowed||low||ending||u.plan==='free'&&paidReturn==='0'));
  show('billing',!$('billingBuy').hidden||u.allowed===false||paidReturn!==null); // otherwise the plan is under More details
}
async function initialize(){
  try{
    const me=await api('/me');
    if(me?.features?.desktopPreview===true){
      try{
        const { mountDesktopPreview }=await import('./desktop-preview.mjs');
        desktopPreview=mountDesktopPreview({document,root:$('desktop'),
          getHost:()=>socket?.readyState===WebSocket.OPEN?selected:null,
          read:path=>wsSend('GET',path,undefined,{timeout:15000}),
        });
        document.querySelector('[data-desktop-nav]').dataset.view='desktop';
        views.push('desktop');
      }catch{ /* Preview never blocks signing in or existing Link views. */ }
    }
    text($('pcstate'),'Signed in as '+me.email);
    show('login',false);show('signout',true);connect();void loadChats();void refreshBilling();await getHosts();
    openFromHash();
  }catch(e){
    show('login',true);show('signout',false);show('workspace',false);show('pair',false);
    state('Sign-in required','Sign in with your JACO account.');
  }
}
document.querySelectorAll('[data-view]').forEach(btn=>btn.addEventListener('click',()=>selectView(btn.dataset.view)));
const desk=desktop({
  activate(view){
    const changed=activeView!==view;
    activeView=view;
    if(view!=='core')setMobileChatFocus(false);
    document.querySelectorAll('[data-view]').forEach(button=>button.setAttribute('aria-current',button.dataset.view===view?'page':'false'));
    if(changed&&view!=='terminal')void refresh(view).catch(e=>error(e.message));
  },
  closeCall(){if(call?.active)void call.hangUp();},
  createConsole:(view,initial)=>localConsole(view,wsSend,initial)
});
document.querySelectorAll('[data-local]').forEach(btn=>btn.onclick=()=>desk.open('terminal',btn.dataset.local));
$('billingBuy').addEventListener('click',async()=>{
  $('billingBuy').disabled=true;
  try{const {url}=await api('/billing/checkout',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});location.assign(url);}
  catch(e){error(e.message==='BILLING_NOT_CONFIGURED'?'Payment is not available yet.':'Could not open the payment page: '+e.message);$('billingBuy').disabled=false;}
});
$('copyOfflineDraft').addEventListener('click',()=>void copyOfflineDraft());
$('revoke').addEventListener('click',async()=>{
  const revoked=selected;
  if(!revoked)return;
  if(!confirm('Revoke access for this Windows computer to JACO Link? It will have to be paired again.'))return;
  try{
    await api('/revoke',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({deviceId:revoked})});
    if(preferred===revoked)preferred=null;
    if(selected===revoked)changeDevice(null);
    deviceDrafts.delete(revoked);error('');await getHosts();
  }catch(e){error('The revocation could not be confirmed: '+e.message);}
});
$('signout').addEventListener('click',async()=>{
  if($('signout').disabled)return;
  // Ends only this browser's session. Paired computers stay paired.
  $('signout').disabled=true;signingOut=true;online=false;hostRequest++;clearTimeout(reconnectTimer);
  const old=socket;socket=null;changeDevice(null);deviceDrafts.clear();preferred=null;clearPending();old?.close();
  setMobileChatFocus(false);show('workspace',false);show('pair',false);
  state('Signing out','');error('');
  try{
    const response=await fetch('/auth/logout',{method:'POST',credentials:'same-origin'});
    if(response.status!==204)throw Error('HTTP_'+response.status);
    location.reload();
  }catch(e){
    // Stay locally disconnected; a failed network response is not a confirmed logout.
    error(t('Sign-out could not be confirmed. Retry Sign out.')+' ('+String(e.message||e)+')');
    $('signout').disabled=false;
  }
});
$('retry').addEventListener('click',()=>{identityError='';if(socket?.readyState!==1)connect();void getHosts().then(()=>{if(selected)void refreshIdentity();});});
$('host').addEventListener('change',event=>{preferred=event.target.value;
  if(!hosts.some(host=>host.online&&host.deviceId===preferred))return;
  changeDevice(preferred);
  show('workspace',false);show('pair',true);$('revoke').hidden=false;
  void getHosts();});
$('send').addEventListener('click',()=>void sendChat());
$('question').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();void (document.querySelector('.composer').dataset.mode==='mission'?startGoal():sendChat());}});
$('start').addEventListener('click',()=>void startGoal());
window.addEventListener('online',()=>{connect();void getHosts();});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){connect();void getHosts();}});
setInterval(()=>{if(document.visibilityState==='visible'&&online){void getHosts();void loadChats();}},30000);
// User reads only. An idle Link tab checks account presence, not quota-bearing runtime data.
function manualButton(id, run){
  const button=$(id);
  if(!button)return;
  button.onclick=async()=>{
    if(button.disabled)return;
    button.disabled=true;
    try{await run();}catch(e){error(e.message);}
    finally{button.disabled=false;}
  };
}
manualButton('refresh-dashboard',refreshCore);
manualButton('refresh-plan',refreshPlan);
manualButton('refresh-approvals',refreshDecisions);
$('receipt-lookup')?.addEventListener('submit',lookupReceipt);
let installEvent;
window.addEventListener('beforeinstallprompt',event=>{
  event.preventDefault();installEvent=event;$('installRemote').hidden=false;
});
$('installRemote').onclick=async()=>{
  const prompt=installEvent;installEvent=null;$('installRemote').hidden=true;
  try{await prompt?.prompt();}catch{text($('updateState'),'Open the browser menu and choose Add to Home screen.');}
};
window.addEventListener('appinstalled',()=>{$('installRemote').hidden=true;installEvent=null;});
setupCall();
void setupPush();
// ---- Connected chats: which chat apps (ChatGPT, Claude, Gemini, Muse...) are signed in to this account. Read from the OAuth grants on the server.
var chats=null,chatsFailed=false;
const ago=at=>{const s=Math.max(0,Math.floor(Date.now()/1000-at));return s<90?t('just now'):s<5400?t('{n} min ago',{n:Math.round(s/60)}):s<129600?t('{n} h ago',{n:Math.round(s/3600)}):t('{n} days ago',{n:Math.round(s/86400)});};
const day=t=>new Date(t*1000).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'});
const SCOPE_TEXT={'jaco.read':'see status and plan','jaco.tools':'read through shared connections','jaco.write':'change through connections with full access','jaco.goal':'give Aura goals','jaco.memory':'shared memory'};
async function loadChats(){
  try{chats=(await api('/assistants')).assistants||[];chatsFailed=false;}catch{chatsFailed=true;}
  drawChats();
}
function chatChip(c){
  const li=el('li','chat-chip');li.dataset.app=c.app||'other';
  const live=Date.now()/1000-c.lastUsedAt<900;
  li.append(el('i','chat-glyph',(c.label||'?').slice(0,1).toUpperCase()),el('span','',c.label||'Chat'),el('em','',(live?t('active · '):'')+ago(c.lastUsedAt)));
  if(live)li.classList.add('live');
  return li;
}
function disconnectButton(c){
  const b=el('button','danger',t('Disconnect'));b.type='button';b.setAttribute('aria-label','Disconnect '+c.label);
  b.addEventListener('click',async()=>{
    if(!confirm('Disconnect '+c.label+'? It loses access to your JACO account at once. You can connect it again later.'))return;
    b.disabled=true;
    try{await api('/assistants/revoke',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:c.id})});error('');await loadChats();}
    catch(e){b.disabled=false;error('The chat could not be disconnected: '+e.message);}
  });
  return b;
}
function chatCard(c){
  const row=el('article','card chat-card');row.dataset.app=c.app||'other';
  const head=el('div','chat-head');head.append(el('i','chat-glyph',(c.label||'?').slice(0,1).toUpperCase()),el('h3','',c.label||'Chat'));
  const how=t(c.kind==='token'?'Personal token':'Signed in');
  row.append(head,el('p','',t('Connected {day} · last used {ago}',{day:day(c.createdAt),ago:ago(c.lastUsedAt)})+' · '+how),
    el('small','',t('Can: ')+(c.scopes||[]).map(x=>t(SCOPE_TEXT[x]||x)).join(', ')+(c.expiresAt?t(' · access ends ')+day(c.expiresAt):'')));
  const actions=el('div','actions');actions.append(disconnectButton(c));row.append(actions);
  return row;
}
function drawChats(){
  const list=Array.isArray(chats)?chats:[];
  const note=chatsFailed?t('Chat connections could not be read right now.'):'';
  const empty=t('No chat is connected yet. Add ChatGPT, Claude, Gemini or Muse so they can work with your computer.');
  const strip=$('chatStrip');
  if(strip){strip.replaceChildren();
    if(list.length)for(const c of list.slice(0,8))strip.append(chatChip(c));
    else strip.append(el('li','chat-empty',note||empty));}
  const full=$('chatList');
  if(full){full.replaceChildren();
    if(list.length)for(const c of list)full.append(chatCard(c));
    else full.append(card(t(note?'Unavailable':'No chats connected'),note||empty));}
  const pair=$('pairChats');
  if(pair){pair.hidden=Boolean(selected);pair.replaceChildren();
    const box=el('div','hud chats-pair-box');box.append(el('h2','',t('Connected chats')));
    if(list.length){const ul=el('ul','chat-strip');for(const c of list.slice(0,8))ul.append(chatChip(c));box.append(ul);
      const a=el('a','link-btn',t('Manage chats'));a.href='/link/assistants.html';box.append(a);}
    else{box.append(el('p','',note||empty));const a=el('a','link-btn',t('Connect a chat'));a.href='/link/assistants.html';box.append(a);}
    pair.append(box);}
}
// ---- Core: live command deck. Every number here is measured in this browser or read from the computer; nothing is invented.
function telemetry(ok,started,path){
  const ms=Math.round(performance.now()-started);tel.calls.push({t:Date.now(),ms,ok});if(tel.calls.length>60)tel.calls.shift();
  const stage=document.querySelector('.stage');if(stage){stage.classList.remove('pulse');void stage.offsetWidth;stage.classList.add('pulse');}
  if(ok)tel.ok++;else{tel.fail++;logEvent('bad','Request failed · '+String(path).split('/').slice(-2).join('/'));}
  if(activeView==='core')drawCore();
}
function logEvent(kind,message){tel.events.unshift({t:new Date(),kind,message:String(message).slice(0,80)});if(tel.events.length>8)tel.events.pop();if(activeView==='core')drawEvents();}
var core={plan:null,approvals:null,memory:null};
const dashboardPrompt=t('Press Update to read work and approvals from the computer.');
function resetReadViews(){
  freshApprovalsFor=null;approvalReadGeneration++;
  core={plan:null,approvals:null,memory:null};
  for(const id of ['plans','approvals','talkApprovals'])$(id).replaceChildren();
  $('talkApprovals').hidden=true;text($('talkDecision'),'');
  for(const id of ['plan-status','approvals-status','receipt-status','approval-chain'])if($(id))text($(id),'');
  if($('receipt-id'))$('receipt-id').value='';
  if($('approval-chain'))$('approval-chain').hidden=true;
  if($('dashboard-status'))text($('dashboard-status'),dashboardPrompt);
  drawCore();
}
async function refreshCore(){
  const target=selected;
  if(!target||socket?.readyState!==WebSocket.OPEN)return text($('dashboard-status'),t('Choose an online computer first.'));
  text($('dashboard-status'),t('Reading dashboard…'));
  const [plan,approvals,memory]=await Promise.allSettled([
    wsSend('GET','/api/aura/plan',undefined,{timeout:25000}),
    wsSend('GET','/api/aura/workbench/approvals',undefined,{timeout:20000}),
    wsSend('GET','/api/aura/workbench/local-memory',undefined,{timeout:20000}),
    refreshIdentity()]);
  if(target!==selected || socket?.readyState!==WebSocket.OPEN)return;
  core.plan=plan.status==='fulfilled'&& !plan.value?.degraded && Array.isArray(plan.value?.plans)?plan.value:null;
  core.approvals=approvals.status==='fulfilled'&&Array.isArray(approvals.value?.items)?approvals.value:null;
  if(core.approvals){approvalReadGeneration++;showApprovals(core.approvals.items,target);}
  core.memory=memory.status==='fulfilled'&&Array.isArray(memory.value?.entries)?memory.value:null;
  text($('dashboard-status'),core.plan&&core.approvals&&core.memory?t('Read at {time}.',{time:new Date().toLocaleTimeString()}):t('Some details could not be read.'));
  drawCore();
}
function setKpi(id,value,sub,tone){const box=$(id);if(!box)return;text(box.querySelector('b'),t(value));text(box.querySelector('em'),t(sub));box.dataset.tone=tone||'';}
// The side panel says what waits for the person and which steps the work is on. Only what the computer returned is shown.
function drawNow(){
  const waiting=core.approvals?.items?.length||0,button=$('nowApprovals'),list=$('nowSteps');
  button.hidden=!waiting;text(button,t('{n} waiting for you',{n:waiting}));
  list.replaceChildren();
  if(!core.plan)return;
  const rows=core.plan.plans.flatMap(p=>Array.isArray(p.nodes)?p.nodes:[]).map(n=>({n,done:planEvidence(n).verified,running:/RUN|ACTIVE|PROGRESS|EXECUT/i.test(String(n.status||''))}));
  if(!rows.length){list.append(el('li','now-none',t('No work is running.')));return;}
  for(const r of [...rows.filter(r=>r.running),...rows.filter(r=>!r.running&&!r.done),...rows.filter(r=>r.done)].slice(0,5)){
    const li=el('li','',r.n.title||r.n.objective||t('Step'));li.dataset.step=r.done?'done':r.running?'running':'waiting';
    li.append(el('small','',t(r.done?'Verified':r.running?'Running':'Waiting')));list.append(li);
  }
}
function drawCore(){
  if(!$('core'))return;
  drawNow();
  const host=hosts.find(h=>h.deviceId===selected);const up=Boolean(host?.online&&socket?.readyState===WebSocket.OPEN);
  setKpi('kpiPc',up?'Online':'Offline',(host?.label||'Windows PC').slice(0,22),up?'ok':'bad');
  const nodes=(core.plan?.plans||[]).flatMap(p=>Array.isArray(p.nodes)?p.nodes:[]);
  const st=s=>String(s.status||'').toUpperCase();
  const done=nodes.filter(n=>planEvidence(n).verified).length;
  const running=nodes.filter(n=>/RUN|ACTIVE|PROGRESS|EXECUT/.test(st(n))).length;
  const waiting=nodes.filter(n=>['READY','PENDING','BLOCKED'].includes(st(n))).length;
  setKpi('kpiMissions',core.plan?String(running):'—',core.plan?done+'/'+nodes.length+' visible steps verified':'not read',running?'ok':'');
  const pend=Array.isArray(core.approvals?.items)?core.approvals.items.length:null;
  setKpi('kpiDecisions',pend===null?'—':String(pend),pend===null?'not read':pend?'needs you':'nothing waiting',pend===null?'':pend?'warn':'ok');
  const mem=Array.isArray(core.memory?.entries)?core.memory.entries.length:null;
  setKpi('kpiMemory',mem===null?'—':String(mem),mem===null?'not read':'knowledge items','');
  const recent=tel.calls.filter(c=>c.ok).slice(-10);const avg=recent.length?Math.round(recent.reduce((a,c)=>a+c.ms,0)/recent.length):null;
  text($('latency'),avg===null?'—':avg+' ms');text($('latencyNote'),t(avg===null?'no round trips yet':avg<400?'Fast':avg<1500?'OK':'Slow'));
  const total=tel.ok+tel.fail;const integrity=total?Math.round(tel.ok/total*1000)/10:null;
  text($('integrity'),integrity===null?'—':integrity+'%');
  $('integrityRing').style.setProperty('--p',String(integrity??0));
  const rows={matrixAnalyze:waiting,matrixDecide:pend??0,matrixExecute:running};
  for(const [id,v] of Object.entries(rows))text($(id),core.plan||id==='matrixDecide'&&pend!==null?String(v):'—');
  const unknownRuntime=/not verified|not connected|not read|checking|out of date/i.test($('runtimeIdentity').textContent);
  const proto=[['protoTls',location.protocol==='https:'?'Active':'Not active',location.protocol==='https:'?'ok':'off'],['protoManual','Per decision · money never auto','ok'],
    ['protoPush',typeof Notification!=='undefined'&&Notification.permission==='granted'?'On':'Off',typeof Notification!=='undefined'&&Notification.permission==='granted'?'ok':'off'],
    ['protoRuntime',unknownRuntime?'Unverified':'Reported',unknownRuntime?'off':'ok']];
  for(const [id,v,tone] of proto){const n=$(id);text(n,t(v));n.dataset.tone=tone;}
  drawFlow();drawEvents();
}
function drawFlow(){
  const c=$('flow');if(!c)return;const r=c.getBoundingClientRect();const dpr=Math.min(2,devicePixelRatio||1);
  c.width=Math.max(1,r.width*dpr);c.height=Math.max(1,r.height*dpr);const g=c.getContext('2d');g.scale(dpr,dpr);
  const w=r.width,h=r.height,pts=tel.calls.slice(-40);
  g.strokeStyle='rgba(168,184,196,.13)';g.lineWidth=1;for(let i=1;i<4;i++){g.beginPath();g.moveTo(0,h*i/4);g.lineTo(w,h*i/4);g.stroke();}
  if(pts.length<2){g.fillStyle='rgba(143,162,196,.7)';g.font='11px system-ui';g.fillText('Activity appears as Aura and the phone talk',8,h/2+4);return;}
  const max=Math.max(200,...pts.map(p=>p.ms));const x=i=>i/(pts.length-1)*w,y=p=>h-6-(p.ms/max)*(h-14);
  const grad=g.createLinearGradient(0,0,w,0);grad.addColorStop(0,'#8ac5f6');grad.addColorStop(1,'#79baff');
  g.beginPath();pts.forEach((p,i)=>i?g.lineTo(x(i),y(p)):g.moveTo(x(i),y(p)));g.strokeStyle=grad;g.lineWidth=2;g.shadowBlur=0;g.stroke();
  g.lineTo(w,h);g.lineTo(0,h);g.closePath();const fill=g.createLinearGradient(0,0,0,h);fill.addColorStop(0,'rgba(138,197,246,.18)');fill.addColorStop(1,'rgba(138,197,246,0)');g.shadowBlur=0;g.fillStyle=fill;g.fill();
  pts.forEach((p,i)=>{if(!p.ok){g.fillStyle='#f87171';g.beginPath();g.arc(x(i),y(p),3,0,7);g.fill();}});
}
function drawEvents(){
  const list=$('events');if(!list)return;list.replaceChildren();
  if(!tel.events.length){list.append(el('li','empty',t('No events yet in this session.')));return;}
  for(const e of tel.events){const li=el('li',e.kind);li.append(el('time','',e.t.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})),el('i','',e.kind==='bad'?'!':'✓'),el('span','',e.message));list.append(li);}
}
document.querySelectorAll('[data-go]').forEach(b=>b.addEventListener('click',()=>selectView(b.dataset.go)));
// Examples fill the message box. They never send anything by themselves, and one picked before signing in is kept for this tab.
const EXAMPLES=/^sv\b/i.test(navigator.language)?{check:'Kontrollera min dator och säg om något behöver åtgärdas.',desktop:'Städa mitt skrivbord och visa ett kvitto på vad som ändrades.',note:'Skriv en kort anteckning åt mig och spara den på datorn.',web:'Öppna webbläsaren och '}
  :{check:'Check my computer and tell me if anything needs attention.',desktop:'Clean up my desktop and show me a receipt of what changed.',note:'Write a short note for me and save it on my computer.',web:'Open the browser and '};
function useExample(name){const box=$('question');if(!EXAMPLES[name])return;box.value=EXAMPLES[name];setMode(name==='check'?'ask':'mission');fitComposer();box.focus();box.setSelectionRange(box.value.length,box.value.length);}
document.querySelectorAll('[data-example]').forEach(b=>b.addEventListener('click',()=>{selectView('core');useExample(b.dataset.example);}));
document.querySelectorAll('[data-draft]').forEach(a=>a.addEventListener('click',()=>{try{sessionStorage.setItem('jaco.link.draft',a.dataset.draft);}catch{/* private mode: the sign-in still works */}}));
function useSavedExample(){try{const name=sessionStorage.getItem('jaco.link.draft');sessionStorage.removeItem('jaco.link.draft');if(name&&!$('question').value)useExample(name);}catch{/* nothing was kept */}}
$('question').addEventListener('input',fitComposer);
manualButton('talkHistory',()=>refreshChat().catch(e=>{throw Error(t('Earlier messages could not be read: ')+e.message);}));
addEventListener('resize',()=>{if(activeView==='core')drawFlow();});

$('wakeButton').addEventListener('click',sendWake);
$('linkStartButton').addEventListener('click',startLink);
renderLinkStart();
mountGauges({document,t});
void initialize();
