// Controlled browser integration test. The test server never starts a model or an agent.
// It uses the real mission store, encrypted chat store, live handler and production client.
import { operatorStageAssets } from '../../runtime/operator-stage/assets.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DurableMissionBus } from '../../runtime/src/server/connected/durableMissionBus.mjs';
import { createAuraChatSession } from '../../runtime/src/server/connected/auraChatSession.mjs';
import { createCognitiveStreamHandler } from '../../runtime/src/server/connected/cognitiveLiveStream.mjs';
import { summarizeNovaMission } from '../../runtime/src/lib/novaActivityText.ts';
import { gameboardProjection, simulateGameboardScenario } from '../../agents/lib/gameboard-fabric.mjs';
import { createGameboardExchange } from '../../agents/lib/gameboard-exchange.mjs';

const release=fileURLToPath(new URL('../../runtime/',import.meta.url));
const require=createRequire(path.join(release,'package.json'));
const express=require('express');
const {chromium}=await import(process.env.JACO_PLAYWRIGHT_MODULE || require.resolve('playwright'));
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-ui-test-'));
let bus=new DurableMissionBus(directory),chat=createAuraChatSession(bus),blockLive=false,blockSession=false,liteAck=false,rejectGoal=false,livePlan=null;
const workstream={snapshot:()=>({events:[]})},liveResponses=new Set(),requests=[];
let linkReceiptsFixture=[], operatorDecisionsFixture=[], boardFeedDown=false, approvalFeedDown=false, holdPlanRead=null;
const code={ 'example.ts':'export const checked = true;\n',
  'preview.html':'<style>body{font-family:system-ui;padding:32px;color:#153345}h1{font-weight:500}</style><h1>Isolerad förhandsvisning</h1><p id="boundary"></p><script>try{window.parent.document.body.dataset.changed="unsafe";document.querySelector("#boundary").textContent="boundary failed";}catch{document.querySelector("#boundary").textContent="isolated";}</script>' };
const file=relative=>({success:true,path:relative,content:code[relative],language:relative.endsWith('.ts')?'typescript':'html',size:code[relative].length,hash:crypto.createHash('sha256').update(code[relative]).digest('hex')});
const missions=()=>bus.listMissions(30).map(base=>{
  const receipts=bus.listEvents(1000).filter(e=>e.missionId===base.id&&e.type==='NOVA_ACTION_RESULT').reverse().map(e=>({...e.payload,at:e.ts}));
  const started=bus.lastMissionEvent(base.id,'NOVA_ACTION_STARTED');
  return summarizeNovaMission({...base,phase:'EXECUTING',receipts,turn:receipts.length},started?.payload?.action);
});
const snapshot=()=>({success:true,schema:'jaco.aura-workbench/v1',observedAt:new Date().toISOString(),
  workplace:{reachable:false,status:'TEST_FIXTURE',agents:[],error:null},seer:{phase:'IDLE',primaryGoal:null,provider:null,model:null},
  mission:null,missions:missions(),runtime:{running:true,workers:[],dispatchPressure:{}},providers:[],skills:[],tools:[],activity:bus.listEvents(100).map(e=>({id:'nova:'+e.seq,at:e.ts,type:e.type,missionId:e.missionId,payload:e.payload})),
  git:{available:true,branch:'test-fixture',tracking:null,ahead:0,behind:0,dirty:false,changes:[]},
  mcp:{schema:'test-fixture',providers:[],sources:[]},approvals:{count:0,items:[],actionRequired:false,activeMandates:[]},integrations:{}});
const app=express();app.use(express.json());
app.get('/api/aura/workbench/live',(req,res)=>{
  if(blockLive)return res.status(503).json({success:false,error:'TEST_CONNECTION_DOWN'});
  liveResponses.add(res);res.on('close',()=>liveResponses.delete(res));
  createCognitiveStreamHandler({bus,workstream,intervalMs:150})(req,res);
});
app.get('/api/aura/workbench',(_req,res)=>res.json(snapshot()));
app.get('/api/aura/workbench/gameboard',(_req,res)=>{
  if(boardFeedDown)return res.status(503).json({success:false,error:'TEST_POSITION_DOWN'});
  res.json({success:true,
    ...gameboardProjection({graphs:null,graphError:'SEER_NOT_RUNNING_IN_TEST',workers:bus.listWorkers(),missions:bus.listMissions(30).map(m=>({...m,reviewAvailable:true})),events:bus.listEvents(100),primaryGoal:bus.listMissions(1)[0]?.goal || null}),
    exchange:createGameboardExchange(bus.db).position('global'),
    linkReceipts:linkReceiptsFixture,
  });
});
app.get('/api/aura/workbench/approvals',(_req,res)=>{
  if(approvalFeedDown)return res.status(503).json({success:false,error:'TEST_APPROVALS_DOWN'});
  res.json({success:true,decisions:operatorDecisionsFixture});
});
app.get('/api/aura/plan',(_req,res)=>{
  const reply=()=>res.json({success:true,plans:livePlan?[livePlan]:[]});
  if(holdPlanRead)return holdPlanRead(reply);
  reply();
});
app.get('/api/aura/workbench/gameboard/events',(req,res)=>res.json({success:true,...createGameboardExchange(bus.db).position(String(req.query.scope||'global'))}));
app.post('/api/aura/workbench/gameboard/events',(req,res)=>{
  try {res.status(201).json({success:true,...createGameboardExchange(bus.db).publish(req.body)});}
  catch(error){res.status(409).json({success:false,error:error.message});}
});
app.post('/api/aura/workbench/gameboard/simulate',(req,res)=>{
  try {res.json({success:true,...simulateGameboardScenario(req.body)});}
  catch(error){res.status(400).json({success:false,error:error.message});}
});

app.get('/api/aura/workbench/project',(_req,res)=>res.json({success:true,root:'/test/Verifiering',git:true,history:[]}));
app.get('/api/aura/workbench/files',(_req,res)=>res.json({success:true,files:Object.keys(code).map(p=>({path:p,size:code[p].length}))}));
app.get('/api/aura/workbench/tree',(_req,res)=>res.json({success:true,path:'',entries:Object.keys(code).map(p=>({name:p,path:p,kind:'file',size:code[p].length}))}));
app.get('/api/aura/workbench/file',(req,res)=>code[req.query.path]?res.json(file(req.query.path)):res.status(404).json({success:false,error:'NOT_FOUND'}));
app.put('/api/aura/workbench/file',(req,res)=>{
  const previous=file(req.body.path);
  requests.push({kind:'save',body:req.body});
  if(req.body.expectedHash!==previous.hash)return res.status(409).json({success:false,error:'WORKBENCH_FILE_CONFLICT'});
  code[req.body.path]=req.body.content;res.json({...file(req.body.path),changed:true});
});
app.get('/api/aura/chat/models',(_req,res)=>res.json({success:true,default:'seer',cloud:[],providers:[]}));
app.get('/api/aura/chat/session',(_req,res)=>blockSession?res.status(503).json({success:false,error:'TEST_SESSION_DOWN'}):res.json({success:true,messages:chat.list()}));
app.post('/api/aura/chat/session/messages',(req,res)=>res.json({success:true,message:chat.append(req.body)}));
app.post('/api/aura/chat',(req,res)=>{
  requests.push({kind:'chat',body:req.body});
  res.json({success:true,reply:'Testsvaret använder de observerade händelserna. Uppdraget fortsätter.',provider:'test-fixture',model:'no-inference'});
});
import {createGoalRequestGuard,findAdmission} from '../../runtime/src/server/connected/goalRecovery.mjs';
const acceptGoalRequest=createGoalRequestGuard();
let lost=false;
const admissions=[];
app.get('/api/aura/workbench/goal-receipt/:requestId',(req,res)=>{
  res.json({success:true,receipt:findAdmission(admissions,req.params.requestId)});
});
app.post('/api/aura/workbench/start-goal',(req,res)=>{
  if(!acceptGoalRequest(req.body))return res.status(202).json({success:false,error:'CHECK_GOAL_RECEIPT'});
  requests.push({kind:'goal',body:req.body});
  if(rejectGoal)return res.status(409).json({success:false,error:'TEST_GOAL_REJECTED'});
  const mission=bus.createMission({goal:req.body.goal,source:'browser-test'});
  if(lost){
    admissions.push({actor:'Aura Workbench',verified:true,type:'strategy.operator_goal.activated',
      receipt:{requestId:req.body.requestId,engine:'seer',goalId:mission.id,execution:'NOT_VERIFIED',blocked:false}});
    return res.destroy();
  }
  res.status(201).json(liteAck?{success:true,lite:true,mission}:{success:true,goal:mission});
});
app.post('/api/aura/workbench/missions/:id/cancel',(req,res)=>{bus.db.prepare("UPDATE missions SET status='CANCELLED' WHERE id=?").run(req.params.id);res.json({success:true});});
// A real, short speech-like signal (vowel formants under a syllable envelope), so the
// controlled voice reply is actual audio, not a stubbed speechSynthesis callback.
let voiceAudio=false;
const speechWav=()=>{
  const rate=22050,count=Math.round(rate*7),pcm=Buffer.alloc(44+count*2);
  pcm.write('RIFF',0);pcm.writeUInt32LE(36+count*2,4);pcm.write('WAVEfmt ',8);pcm.writeUInt32LE(16,16);pcm.writeUInt16LE(1,20);pcm.writeUInt16LE(1,22);
  pcm.writeUInt32LE(rate,24);pcm.writeUInt32LE(rate*2,28);pcm.writeUInt16LE(2,32);pcm.writeUInt16LE(16,34);pcm.write('data',36);pcm.writeUInt32LE(count*2,40);
  for(let i=0;i<count;i++){
    const t=i/rate,syllable=Math.max(0,Math.sin(2*Math.PI*3.2*t))**.6,fade=Math.min(1,t*20,(count/rate-t)*20);
    const v=(Math.sin(2*Math.PI*140*t)*.5+Math.sin(2*Math.PI*720*t)*.35+Math.sin(2*Math.PI*1240*t)*.2)*syllable*fade*.55;
    pcm.writeInt16LE(Math.round(v*32767),44+i*2);
  }
  return pcm;
};
app.post('/api/aura/voice/speak',(req,res)=>{
  requests.push({kind:'voice',body:req.body});
  if(!voiceAudio)return res.status(503).json({success:false,error:'TEST_ENDPOINT_UNAVAILABLE'});
  res.setHeader('content-type','audio/wav');res.end(speechWav());
});
app.use('/api',(_req,res)=>res.status(503).json({success:false,error:'TEST_ENDPOINT_UNAVAILABLE'}));
const clientDist=process.env.JACO_UI_DIST || path.join(release,'dist');
app.use(express.static(clientDist));
app.get('*',(_req,res)=>res.sendFile(path.join(clientDist,'index.html')));
const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({headless:true,...(process.env.JACO_BROWSER_EXECUTABLE?{executablePath:process.env.JACO_BROWSER_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-angle=swiftshader']}: {})});
const page=await browser.newPage({viewport:{width:1440,height:960},deviceScaleFactor:1,reducedMotion:'no-preference'});
page.setDefaultTimeout(30000);
if(process.env.JACO_TEST_CPU_THROTTLE){const cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setCPUThrottlingRate',{rate:Number(process.env.JACO_TEST_CPU_THROTTLE)});}
// Existing functional contract uses Swedish labels; English is verified independently below.
await page.addInitScript(() => {
  // Sandbox previews intentionally have no storage origin; never weaken their isolation.
  try { if (localStorage.getItem('jaco:aura:ui-language:v1') === null) localStorage.setItem('jaco:aura:ui-language:v1', 'sv'); }
  catch { /* Opaque-origin preview frame. */ }
});
// Monaco may reject an already-running language/model task when an editor is
// deliberately disposed (e.g. after changing projects). This exact cancellation
// is not an app exception; any other page error still fails the browser gate.
const errors=[];
const expectedEditorCancels=[];
page.on('pageerror',error=>{
  const detail=error.stack||error.message;
  const fromMonaco=/assets\/AuraCodeEditor-[^\s]+\.js/.test(detail);
  const cancelled=/^Cancel(?:ed|led): Cancel(?:ed|led)(?:\n|$)/.test(detail);
  const duringDisposal=/\.(?:dispose|cancel) \(/.test(detail);
  if(fromMonaco && cancelled && duringDisposal){
    expectedEditorCancels.push(detail);
    console.log('MONACO_EXPECTED_DISPOSAL_CANCELLATION');
    return;
  }
  errors.push(detail);
  console.error("PAGE_ERROR "+detail);
});
const results=[];const passed=name=>{results.push(name);console.log('PASS '+name);};
const input=()=>page.getByRole('textbox',{name:'Meddelande till JACO'});
// Exercise the same work navigation a real user sees at the current viewport.
const canvas = label => ({ click: async () => {
  const mobile = await page.evaluate(() => innerWidth < 768);
  if (!mobile) {
    if (label === 'Samtal') await page.getByRole('button', { name: 'Visa samtalet', exact: true }).click();
    else await page.getByRole('navigation', { name: 'Arbetsyta' }).getByRole('button', { name: label, exact: true }).click();
    return;
  }
  if (['Samtal', 'Arbete', 'Driftstatus'].includes(label)) {
    await page.getByRole('navigation', { name: 'Mobilnavigation' }).getByRole('button', { name: label, exact: true }).click();
    return;
  }
  await page.getByRole('navigation', { name: 'Mobilnavigation' }).getByRole('button', { name: 'Fler funktioner' }).click();
  await page.getByRole('dialog', { name: 'Din arbetsyta' }).getByRole('button', { name: label, exact: true }).click();
} });
const screenshot=async name=>{
  if(!process.env.JACO_UI_SCREENSHOTS)return;
  fs.mkdirSync(process.env.JACO_UI_SCREENSHOTS,{recursive:true});
  await page.evaluate(()=>{
    let marker=document.getElementById('ui-test-marker');
    if(!marker){marker=document.createElement('div');marker.id='ui-test-marker';marker.textContent='SIMULATED · Kontrollerad webbläsarverifiering, ingen agentkörning';marker.style.cssText='position:fixed;bottom:0;right:0;background:#263747;color:#b6c8d5;font:9px system-ui;padding:4px 8px;z-index:99999;';document.body.append(marker);}
  });
  await page.screenshot({path:path.join(process.env.JACO_UI_SCREENSHOTS,name+'.png')});
};
try {
  // Load the shipped HTML. A permissive DOM stub previously invented a missing
  // camera button, hiding a startup exception before approval polling began.
  const desktop=await browser.newPage({viewport:{width:1440,height:900},locale:'sv-SE'});
  try {
    desktop.setDefaultTimeout(15000);
    const assets=operatorStageAssets(release);
    assert.ok(assets.available(),'Desktop release assets');
    const decisions=[],errors=[];
    desktop.on('pageerror',error=>errors.push(error.message));
    await desktop.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==base)return route.abort();
      const asset=assets.resolve(url.pathname);
      if(asset)return route.fulfill({contentType:asset.type,body:assets.read(asset)});
      if(req.resourceType()==='eventsource')return route.fulfill({contentType:'text/event-stream',body:': keepalive\n\n'});
      if(url.pathname.endsWith('/decision')){
        decisions.push(req.postDataJSON());
        return route.fulfill({json:{success:true,approvalId:'tool:fixture',decision:'approve',outcome:'recorded'}});
      }
      return route.fulfill({json:{success:true,choices:[],providers:[],messages:[],
        schema:'jaco.operator-approval-center/v1',items:decisions.length?[]:[
          {id:'tool:fixture',status:'PENDING',title:'Review HTTP client',risk:'LOW',actions:['approve','reject']}
        ]}});
    });
    await desktop.goto(base+'/#models',{waitUntil:'domcontentloaded'});
    await desktop.locator('body[data-init-state="ready"]').waitFor();
    await desktop.locator('[data-app="settings"] .settings-group').waitFor();
    await desktop.getByText('API Vault',{exact:true}).click();
    await desktop.getByText('Preview',{exact:true}).waitFor();
    await desktop.locator('#setupClose').click();
    await desktop.locator('#galleryRunning').getByText('Decisions (1)').click();
    await desktop.getByText('Review HTTP client',{exact:true}).first().click();
    assert.equal(decisions.length,0);
    desktop.once('dialog',dialog=>dialog.accept());
    await desktop.getByRole('button',{name:'Approve',exact:true}).click();
    await desktop.getByText('No decisions or blockers.',{exact:true}).waitFor();
    assert.equal(decisions.length,1);
    assert.equal(decisions[0].confirmation.approvalId,'tool:fixture');
    assert.equal(decisions[0].confirmation.acknowledged,true);
    assert.deepEqual(errors,[]);
    passed('Desktop mounts real markup, opens Vault and completes one scoped tool decision');
  } finally {await desktop.close();}
  const setupPage=await browser.newPage({locale:'sv-SE'});
  try {
    const calls=[];
    await setupPage.route('**/*',route=>{
      const req=route.request(), url=new URL(req.url());
      if(url.pathname==='/setup.js'||url.pathname==='/setup-steps.mjs'){
        return route.fulfill({contentType:'text/javascript',path:path.join(release,'operator-stage',url.pathname==='/setup.js'?'setup.js':'setupSteps.mjs')});
      }
      if(url.pathname==='/vault-test')return route.fulfill({contentType:'text/html',body:'<button id="setupBtn"></button><div id="setup"><div id="setupBody"></div></div>'});
      if(url.pathname==='/api/aura/model'){
        const {provider,model}=req.postDataJSON();
        return route.fulfill({json:{success:true,choice:{provider:provider==='wrong'?'other':provider,model}}});
      }
      if(url.pathname.endsWith('/secrets/bulk-import')){
        const {text,dryRun}=req.postDataJSON();
        calls.push({dryRun,lines:text.split('\n').length});
        const names=text.split('\n').map(line=>line.split('=')[0]);
        return route.fulfill({json:{success:true,ready:dryRun?names:[],imported:dryRun?[]:names,kept:[],pending:[],failed:[]}});
      }
      return route.fulfill({json:{success:true}});
    });
    await setupPage.goto(base+'/vault-test');
    await setupPage.evaluate(async()=>{(await import('/setup.js')).open('vault');});
    const input=setupPage.locator('input[type=password]');
    await input.fill('OPENAI_API_KEY=fixture-one');
    const save=setupPage.getByRole('button',{name:'Import',exact:true});
    assert.ok(await save.isDisabled());
    await setupPage.getByText('Preview',{exact:true}).click();
    await setupPage.getByText(/Ready: OPENAI_API_KEY/).waitFor();
    await input.evaluate(el=>{
      const data=new DataTransfer();
      data.setData('text/plain','OPENAI_API_KEY=fixture-one\nRENDER_API_KEY=fixture-two');
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true}));
    });
    assert.ok(await save.isDisabled());
    await setupPage.getByText('Preview',{exact:true}).click();
    await setupPage.getByText(/Ready: OPENAI_API_KEY, RENDER_API_KEY/).waitFor();
    await save.click();
    await setupPage.getByText(/Imported: OPENAI_API_KEY, RENDER_API_KEY/).waitFor();
    assert.equal(await input.inputValue(),'');
    assert.doesNotMatch(await setupPage.locator('body').innerText(),/fixture-/);
    assert.deepEqual(calls,[{dryRun:true,lines:1},{dryRun:true,lines:2},{dryRun:false,lines:2}]);
    const checked=await setupPage.evaluate(async()=>{
      const {selectDesktopModel}=await import('/setup.js');
      const selected=await selectDesktopModel('fixture','test');
      let rejected=false;
      try{await selectDesktopModel('wrong','test');}catch(e){rejected=e.message==='MODEL_NOT_CONFIRMED';}
      return {selected,rejected};
    });
    assert.deepEqual(checked,{selected:{provider:'fixture',model:'test'},rejected:true});
    passed('Desktop requires the exact provider and model from the runtime');
    passed('Desktop Vault defaults to English, invalidates old previews and clears masked batch input');
  } finally {await setupPage.close();}
  const english = await browser.newPage({viewport:{width:1440,height:900}});
  try {
    let languageWrites=0, language='en';
    await english.route('**/api/aura/operator-language',route=>{
      if(route.request().method()==='PUT'){
        if(++languageWrites===1)return route.fulfill({status:503,json:{success:false}});
        language=route.request().postDataJSON().language;
      }
      return route.fulfill({json:{success:true,language}});
    });
    let modelWrites=0;
    await english.addInitScript(()=>localStorage.setItem('jaco:aura:chat-provider:v2',JSON.stringify({provider:'stale',model:'old'})));
    await english.route('**/api/aura/model',route=>{
      if(route.request().method()!=='GET')modelWrites++;
      return route.fulfill({json:{success:true,choice:{provider:'desktop',model:'selected'}}});
    });
    await english.goto(base,{waitUntil:'domcontentloaded'});
    assert.equal(await english.evaluate(() => document.documentElement.lang),'en','English must be the default on a fresh browser');
    await english.getByRole('navigation',{name:'Workspace'}).getByRole('button',{name:'Work',exact:true}).waitFor();
    await english.getByRole('textbox',{name:'Message to JACO'}).fill('Debug the code and run tests');
    assert.equal(await english.getByTestId('jaco-chat-send').getAttribute('data-handoff'),'true');
    await english.getByRole('textbox',{name:'Message to JACO'}).fill('Keep the same Aura draft');
    await english.getByRole('navigation',{name:'Workspace'}).getByRole('button',{name:'Runtime details',exact:true}).click();
    await english.getByTestId('agent-board').waitFor();
    assert.equal(await english.getByRole('button',{name:'New mission',exact:true}).count(),0);
    await english.getByRole('button',{name:'Open Aura conversation',exact:true}).click();
    assert.equal(await english.getByRole('textbox',{name:'Message to JACO'}).inputValue(),'Keep the same Aura draft');
    assert.equal(requests.some(r=>r.kind==='goal'),false,'runtime details must not start a parallel mission');
    passed('Runtime details shares the original Aura conversation without a second goal composer');
    await english.getByText('desktop / selected',{exact:true}).first().waitFor();
    assert.equal(modelWrites,0);
    passed('IDE honors Desktop route without replaying stale browser credentials or model writes');
    await english.getByRole('combobox',{name:'Language'}).selectOption('sv');
    await english.getByRole('navigation',{name:'Arbetsyta'}).getByRole('button',{name:'Arbete',exact:true}).waitFor();
    await english.getByRole('alert').filter({hasText:'Aura kunde inte bekräfta'}).getByRole('button').click();
    await english.waitForFunction(()=>localStorage.getItem('jaco:aura:ui-language:v1')==='sv');
    assert.equal(languageWrites,2);
    await english.reload({waitUntil:'domcontentloaded'});
    assert.equal(await english.evaluate(() => document.documentElement.lang),'sv','Operator language preference must persist');
    const composer=english.getByRole('textbox',{name:'Meddelande till JACO'});
    await composer.fill('Fixa koden och testa ändringen');
    assert.equal(await english.getByTestId('jaco-chat-send').getAttribute('data-handoff'),'true');
    await composer.fill('Fixa koden och testa ändringen?');
    assert.equal(await english.getByTestId('jaco-chat-send').getAttribute('data-handoff'),'false');
    assert.equal(languageWrites,2);
    passed('Language retry survives reload; missions go to the background and questions stay in chat');
    passed('New IDE sessions default to English; Swedish toggle persists across reload');
  } finally { await english.close(); }
  // The host can be paired while the workspace access endpoint is temporarily down.
  // Recovery must not require refreshing the IDE or change any consent setting.
  const devicesPage = await browser.newPage({viewport:{width:1366,height:768}});
  try {
    let accessReads=0;
    await devicesPage.route('**/api/aura/workbench/link/status', route => route.fulfill({json:{success:true,state:'CONNECTED',configured:true,pairing:null,remoteUrl:'https://jacocode.com/link/remote.html'}}));
    await devicesPage.route('**/api/aura/workbench/link/workspace/access', route => {
      assert.equal(route.request().method(),'GET');
      accessReads++;
      return accessReads===1
        ? route.fulfill({status:503,json:{success:false,error:'TEST_ACCESS_DOWN'}})
        : route.fulfill({json:{success:true,access:'read',mandate:null,standingAccess:false}});
    });
    await devicesPage.goto(base,{waitUntil:'domcontentloaded'});
    await devicesPage.getByRole('navigation',{name:'Project tools'}).getByRole('button',{name:'Devices',exact:true}).click();
    const card=devicesPage.getByRole('region',{name:'JACO Link',exact:true});
    const retry=card.getByRole('button',{name:'Retry loading permissions'});
    await retry.waitFor();
    assert.match(await card.textContent(),/TEST_ACCESS_DOWN/);
    const tools=card.getByRole('combobox',{name:'Computer tools for assistants'});
    assert.equal(await tools.count(),0,'no controls until authoritative access is loaded');
    await retry.click();
    await tools.waitFor();
    assert.equal(await tools.inputValue(),'read');
    assert.equal(await tools.isEnabled(),true);
    assert.equal(accessReads,2);
    passed('Devices recovers workspace permission loading without an IDE restart or extra consent');
  } finally { await devicesPage.close(); }
  // Remote is a view of this SAME production UI and fixture runtime, never
  // a parallel mission service. Exercise the actual 393px phone viewport.
  const remote = await browser.newPage({viewport:{width:393,height:852},deviceScaleFactor:1});
  try {
    await remote.goto(base+'/?remote=1',{waitUntil:'domcontentloaded'});
    const remoteNav = remote.getByRole('navigation',{name:'Remote control'});
    await remoteNav.getByRole('button',{name:'Chat',exact:true}).waitFor();
    await remote.getByRole('button',{name:'Sign out of Remote'}).waitFor();
    assert.equal(await remote.locator('link[rel="manifest"]').getAttribute('href'),'/remote.webmanifest');
    assert.equal(await remote.locator('.cognitive-workspace').getAttribute('data-remote-mode'),'true');
    assert.equal(await remote.locator('.cognitive-rail').evaluate(el=>getComputedStyle(el).display),'none');
    await remote.getByRole('textbox',{name:'Message to JACO'}).fill('Retain remote draft');
    await remoteNav.getByRole('button',{name:'Mission',exact:true}).click();
    await remote.getByTestId('aura-live-stage').waitFor();
    await remoteNav.getByRole('button',{name:'Plan',exact:true}).click();
    await remote.getByTestId('strategy-board').waitFor();
    await remoteNav.getByRole('button',{name:'Results',exact:true}).click();
    await remoteNav.getByRole('button',{name:'Chat',exact:true}).click();
    assert.equal(await remote.getByRole('textbox',{name:'Message to JACO'}).inputValue(),'Retain remote draft');
    assert.equal(await remote.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'remote must not overflow phone viewport');
    assert.equal(requests.some(item=>item.kind==='goal'),false,'remote navigation cannot create missions');
    if(process.env.JACO_UI_SCREENSHOTS){
      fs.mkdirSync(process.env.JACO_UI_SCREENSHOTS,{recursive:true});
      await remote.screenshot({path:path.join(process.env.JACO_UI_SCREENSHOTS,'jaco-remote-mobile.png')});
    }
    passed('Remote PWA uses one Aura chat, phone navigation and preserves the draft without creating a mission');
  } finally { await remote.close(); }
  // Same binary, same owner, same full UI on a laptop. The ?remote=1
  // parameter authenticates a remote session but must not force phone UX.
  const laptop = await browser.newPage({viewport:{width:1366,height:768}});
  try {
    await laptop.goto(base+'/?remote=1',{waitUntil:'domcontentloaded'});
    await laptop.locator('.cognitive-workspace').waitFor();
    assert.equal(await laptop.locator('.cognitive-workspace').getAttribute('data-remote-mode'),'true',
      'laptop remote session still checks pairing and revocation');
    assert.equal(await laptop.locator('.cognitive-remote-navigation').evaluate(el=>getComputedStyle(el).display),'none',
      'laptop must not use a separate phone-only navigation');
    assert.notEqual(await laptop.locator('.cognitive-rail').evaluate(el=>getComputedStyle(el).display),'none',
      'laptop should show the exact canonical desktop IDE rail');
    await laptop.getByRole('navigation',{name:/^(Workspace|Arbetsyta)$/}).waitFor();
    assert.equal(await laptop.locator('.cognitive-workspace').count(),1);
    assert.equal(await laptop.locator('.cognitive-rail').count(),1);
    passed('Paired laptop renders the canonical desktop JACO GUI rather than the phone shell');
  } finally { await laptop.close(); }
  blockSession=true;
  await page.goto(base,{waitUntil:'networkidle'});
  await page.getByRole('button',{name:'Försök läsa igen'}).waitFor();
  await input().fill('Bevarat vid återanslutning');
  blockSession=false;
  await page.getByRole('button',{name:'Försök läsa igen'}).click();
  await page.getByRole('heading',{name:'Vad vill du skapa?'}).waitFor();
  assert.equal(await input().inputValue(),'Bevarat vid återanslutning');
  await input().fill('');
  passed('A failed initial history read can reconnect without losing the draft');
  await page.goto(base,{waitUntil:'networkidle'});
  await page.getByRole('heading',{name:'Vad vill du skapa?'}).waitFor();
  const wordmark=page.locator('.cognitive-brand img[alt="JACO CODE - Aura"]');
  assert.equal(await wordmark.count(),1,'one actual JACO wordmark distinct from the Aura avatar');
  assert.equal(await wordmark.evaluate(img=>img.naturalWidth>0),true);
  await page.waitForFunction(()=>{
    const root=document.querySelector('.cognitive-brand jaco-aura-button')?.shadowRoot;
    const still=root?.querySelector('img.still');
    const videos=[...(root?.querySelectorAll('video')||[])];
    return still?.naturalWidth>0 && videos.length===2 && videos.every(v=>v.readyState>=1&&v.videoWidth>0);
  },undefined,{timeout:15000});
  passed('Production IDE loads the selected Aura image and both films, not the broken-image fallback');
  assert.equal(await page.locator('.monaco-editor').count(),0,'defer the editor until a file is opened');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  passed('Production client opens with the real JACO brand, one conversation and no overflow');
  // Check actual computed production theme, not a mock/design image.
  const visual=await page.locator('.cognitive-workspace').evaluate(root=>{
    const rgb=value=>(value.match(/[\d.]+/g)||[]).slice(0,3).map(Number);
    const luminance=value=>rgb(value).map(c=>{const n=c/255;return n<=.04045?n/12.92:Math.pow((n+.055)/1.055,2.4);}).reduce((a,c,i)=>a+c*[.2126,.7152,.0722][i],0);
    const ratio=(a,b)=>{const values=[luminance(a),luminance(b)].sort((x,y)=>y-x); return (values[0]+.05)/(values[1]+.05);};
    const rootStyle=getComputedStyle(root);
    const box=root.querySelector('.cognitive-input-box');
    const input=box?.querySelector('textarea');
    if(!box||!input)throw Error('canonical composer missing');
    return {background:rootStyle.backgroundColor, composerBackground:getComputedStyle(box).backgroundColor, contrast:ratio(rootStyle.color,rootStyle.backgroundColor), composer:ratio(getComputedStyle(input).color,getComputedStyle(box).backgroundColor)};
  });
  assert.equal(visual.background,'rgb(29, 31, 33)','canonical titanium working surface');
  assert.equal(visual.composerBackground,'rgb(55, 59, 63)','composer contrast is measured on its lightest tone, not on transparency');
  assert.ok(visual.contrast>=4.5&&visual.composer>=4.5,'primary text on tested solid surfaces must be readable');
  passed('Titanium theme preserves readable primary and composer text on measured solid surfaces');
  // The wave and the shadows move; the frame lines do not. Reduced motion stops everything.
  const depth=()=>page.evaluate(()=>{
    const box=document.querySelector('.cognitive-input-box'),rect=box.getBoundingClientRect(),style=getComputedStyle(box);
    return {wave:[...document.querySelectorAll('.titanium-field>i')].map(e=>getComputedStyle(e).transform),shadow:getComputedStyle(box,'::before').transform,
      frame:[rect.x,rect.y,rect.width,rect.height,style.boxShadow,style.backgroundImage,style.animationName].join('|'),
      blocks:getComputedStyle(document.querySelector('.titanium-field')).pointerEvents};
  });
  const before=await depth();await page.waitForTimeout(700);const after=await depth();
  assert.equal(before.wave.length,2);assert.equal(before.blocks,'none');
  assert.ok(before.wave.every((value,i)=>value!==after.wave[i]),'both wave layers move');
  assert.notEqual(before.shadow,after.shadow,'the shadow under the composer moves');
  assert.equal(before.frame,after.frame,'the frame line and its glow stay still');
  await page.emulateMedia({reducedMotion:'reduce'});
  const still=await depth();await page.waitForTimeout(400);
  assert.deepEqual(await depth(),still,'reduced motion stops the wave and the shadows');
  assert.deepEqual([...still.wave,still.shadow],['none','none','none']);
  await page.emulateMedia({reducedMotion:'no-preference'});
  passed('Titanium frames stand still while the wave and shadows move, and reduced motion stops them');
  await screenshot('cognitive-workspace-desktop');
  for(const width of [360,393,412]){
    await page.setViewportSize({width,height:852});
    const navigation=page.getByRole('navigation',{name:'Mobilnavigation'});
    await navigation.waitFor();
    const dimensions=await navigation.evaluate(nav=>({width:document.documentElement.scrollWidth,viewport:innerWidth,buttons:[...nav.querySelectorAll('button')].map(b=>{const rect=b.getBoundingClientRect();return {width:rect.width,height:rect.height,inView:rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight};})}));
    assert.ok(dimensions.width<=width,'no horizontal document overflow at '+width);
    assert.ok(dimensions.buttons.every(b=>b.width>=44&&b.height>=44&&b.inView),'visible 44px navigation targets at '+width);
    const headerFits=await page.locator('.cognitive-topbar').evaluate(header=>
      [...header.querySelectorAll('button, select')].every(control=>{
        const rect=control.getBoundingClientRect();
        return !rect.width||(rect.left>=0&&rect.right<=innerWidth);
      }));
    assert.ok(headerFits,'top bar controls fit at '+width);
    await screenshot('jaco-visual-'+width+'px');
  }
  await page.setViewportSize({width:1440,height:960});
  passed('Canonical mobile controls remain within the viewport at three phone sizes');
  const portraitTrigger=page.locator('.cognitive-brand jaco-aura-button').getByRole('button',{name:'Öppna Aura'});
  const portrait=page.getByRole('dialog',{name:'Aura',exact:true});
  await input().fill('Porträttet bevarar utkastet');
  await page.emulateMedia({reducedMotion:'reduce'});
  // Release gate: avatar OFF until the correct Blender Aura is hash-verified.
  // The dialog must show the visible reason, render no canvas/model/fallback,
  // and keep chat/call/voice answerable without a portrait.
  for(const width of [1440,360,393,412]){
    await page.setViewportSize({width,height:852});
    await portraitTrigger.click();
    await portrait.waitFor();
    const off=portrait.locator('[data-avatar="off"]');
    await off.waitFor();
    assert.match(await off.textContent(),/3D-avatar avstängd: rätt Blender-Aura är inte hash-verifierad/,'visible avatar-off reason at '+width);
    assert.equal(await off.getAttribute('data-avatar-reason'),'not-hash-verified');
    assert.equal(await portrait.locator('canvas').count(),0,'no portrait canvas/model while avatar is off');
    // The scene holds only the selected 2D Aura button, never an unverified 3D model or extra photo.
    const aura=portrait.locator('.aura-portrait-scene jaco-aura-button');
    assert.equal(await aura.count(),1,'one selected 2D Aura button stands in the scene');
    assert.equal(await portrait.locator('img').count(),1,'only the selected Aura still, not a fallback photograph');
    await aura.locator('img.still').evaluate(img=>img.decode());
    assert.ok(await aura.locator('img.still').evaluate(img=>img.naturalWidth>0&&!img.classList.contains('unavailable')),'selected 2D still must decode');
    const bounds=await portrait.boundingBox();
    assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width,'portrait dialog fits viewport at '+width);
    if(width===1440||width===393)await screenshot('aura-avatar-off-'+width);
    await page.keyboard.press('Escape');
    await portrait.waitFor({state:'detached'});
    assert.equal(await input().inputValue(),'Porträttet bevarar utkastet');
  }
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.setViewportSize({width:1440,height:960});
  passed('3D avatar remains off with visible hash-verification reason; selected 2D still loads and chat draft is preserved on desktop and phones');
  await portraitTrigger.click();
  await portrait.locator('[data-avatar="off"]').waitFor();
  assert.equal(await portrait.locator('canvas').count(),0,'reopening never silently loads a fallback avatar');
  await page.keyboard.press('Escape');
  await portrait.waitFor({state:'detached'});
  passed('Reopening the Aura dialog keeps the avatar off instead of silently falling back');
  await input().fill('Behåll mitt utkast');
  await canvas('Kod').click();await canvas('Samtal').click();
  assert.equal(await input().inputValue(),'Behåll mitt utkast');
  await page.locator('.cognitive-contextbar').click();
  await page.keyboard.press('Control+Shift+Digit2');
  assert.equal(await page.getByRole('navigation',{name:'Arbetsyta'}).getByRole('button',{name:'Kod',exact:true}).getAttribute('aria-pressed'),'true');
  await page.keyboard.press('Control+Shift+Digit1');
  assert.equal(await page.getByRole('navigation',{name:'Arbetsyta'}).getByRole('button',{name:'Arbete',exact:true}).getAttribute('aria-pressed'),'true');
  await input().focus();
  await page.keyboard.press('Control+Shift+Digit4');
  assert.equal(await page.getByRole('navigation',{name:'Arbetsyta'}).getByRole('button',{name:'Arbete',exact:true}).getAttribute('aria-pressed'),'true','editing chat must not switch views');
  assert.equal(await input().inputValue(),'Behåll mitt utkast');
  await page.setViewportSize({width:393,height:852});
  await canvas('Arbete').click();
  await page.getByTestId('aura-live-stage').waitFor();
  await page.getByRole('button',{name:'Granska verktygsbeslut',exact:true}).click();
  await page.getByRole('dialog',{name:'Beslut som behöver dig'}).waitFor();
  await page.getByRole('button',{name:'Stäng beslutspanelen'}).click();
  passed('Desktop controls open decisions without changing the workspace');
  assert.equal(await page.getByRole('navigation',{name:'Mobilnavigation'}).getByRole('button',{name:'Arbete',exact:true}).getAttribute('aria-pressed'),'true');
  await canvas('Samtal').click();
  await canvas('Belägg').click();
  await canvas('Samtal').click();
  assert.equal(await input().inputValue(),'Behåll mitt utkast');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  passed('Desktop and mobile view changes retain the same draft and conversation session');
  await canvas('Intelligens Connect').click();
  await page.getByTestId('strategy-board').waitFor();
  // Operator can open the actual local memory view from the Gameboard on a mobile viewport.
  await page.getByTestId('gameboard-memory-section').locator('summary').click();
  await page.getByTestId('memory-gameboard').locator('button').first().click();
  await page.getByRole('region',{name:'Minnets innehåll och beslut'}).waitFor();
  await page.getByTestId('memory-gameboard').getByRole('button',{name:'Stäng minnet'}).click();
  // The operator-facing blueprint is primary; the technical simulator opens on demand.
  assert.equal(await page.locator('section[aria-label="Shared gameboard"]').count(),0);
  await page.getByText(/^(Teknisk vy|Technical view)$/).click();
  await page.locator('section[aria-label="Shared gameboard"]').waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'Gameboard must not overflow Android-size viewport');
  await canvas('Samtal').click();
  assert.equal(await input().inputValue(),'Behåll mitt utkast','Gameboard cannot discard the mobile conversation draft');
  passed('Gameboard tab fits mobile viewport and preserves one conversation');

  await canvas('Intelligens Connect').click();
  await page.getByTestId('strategy-board').waitFor();
  // The operator-facing blueprint is primary; the technical simulator opens on demand.
  await page.getByText(/^(Teknisk vy|Technical view)$/).click();
  await page.locator('section[aria-label="Shared gameboard"]').waitFor();
  await page.getByText('Aura planning: Planner unavailable').waitFor();
  await page.getByTestId('gameboard-operational-position').waitFor();
  await page.getByTestId('gameboard-durable-evidence').waitFor();
  await page.getByText('Optional scenario laboratory · simulation only').click();
  await page.locator('section[aria-label="Shared gameboard"] input[list="gameboard-tools"]').first().fill('mcp:git:git_status');
  const technical = page.getByText(/^(Teknisk vy|Technical view)$/);
  const simulator = page.locator('section[aria-label="Shared gameboard"]');
  await technical.click();
  await simulator.waitFor({state:'hidden'});
  await technical.click();
  await simulator.waitFor();
  assert.equal(await simulator.locator('input[list="gameboard-tools"]').first().inputValue(),'mcp:git:git_status');
  await page.getByRole('button',{name:'Simulate without execution'}).click();
  await page.getByText('Executed: no', {exact:false}).waitFor();
  assert.equal(bus.listMissions(10).length,0,'a hypothetical strategy cannot create a mission');
  await canvas('Samtal').click();
  assert.equal(await input().inputValue(),'Behåll mitt utkast');
  passed('Native Gameboard runs a real pure scenario without executing or losing the chat');

  await input().fill('');await screenshot('cognitive-workspace-mobile');
  await page.setViewportSize({width:1440,height:960});
  const mission=bus.createMission({goal:'Testuppdrag: verifiera HTTP-klienten',source:'browser-test'});
  bus.event('NOVA_ACTION_STARTED',{missionId:mission.id,payload:{action:{id:'read-example',type:'repo-read',data:{path:'example.ts'}}}});
  await page.locator('[data-event-id="mission:2"]').waitFor({state:'attached'});
  assert.equal(await page.locator('.cognitive-chat-scroll [data-event-id="mission:2"]').count(),0,
    'a runtime step must not occupy the human conversation');
  await page.getByTestId('jaco-chat-diagnostics').locator('summary').first().click();
  await page.locator('.cognitive-background-events > summary').click();
  await page.locator('[data-event-id="mission:2"]').waitFor();
  assert.equal(await page.locator('[data-event-id="mission:2"]').count(),1);
  await page.locator('[data-mission-id]').waitFor({state:'attached',timeout:10000});
  passed('A real SSE event is accessible exactly once in diagnostics while chat remains readable');
  bus.event('NOVA_ACTION_RESULT',{missionId:mission.id,payload:{actionId:'read-example',type:'repo-read',ok:true,verified:false,result:{path:'example.ts'}}});
  // Evidence outcome is the contract; its translated label depends on the
  // current UI language and must never be mistaken for verified success.
  await page.locator('[data-event-id="mission:3"][data-outcome="unverified"]').waitFor();
  await page.locator('[data-event-id="mission:3"] .cognitive-proof[data-outcome="unverified"]').waitFor();
  await canvas('Intelligens Connect').click();
  await page.getByText(/^(Teknisk vy|Technical view)$/).click();
  await page.getByTestId('gameboard-mission-list').waitFor();
  await page.getByTestId('gameboard-operational-position').getByText('Testuppdrag: verifiera HTTP-klienten').first().waitFor();
  await page.getByTestId('gameboard-durable-evidence').getByText('NOVA_ACTION_RESULT').first().waitFor();
  await page.getByRole('button',{name:'Review execution & evidence'}).first().click();
  await page.locator('.cognitive-evidence-scroll').waitFor();
  passed('Gameboard renders durable mission evidence and opens the existing review without another agent');
  await canvas('Samtal').click();
  // USER-AGENT SIMULATION: a person opens Gameboard after a real durable mission
  // event, navigates a dynamically published SEER-style DAG, then SEER revises
  // its observed status. The fixture models PLAN OBSERVATION only: no model has
  // run here and no synthetic action is promoted to real execution.
  livePlan={
    id:'user-journey-graph',title:'Validated gateway',objective:'Deliver a validated gateway',
    intuition:'Create a trustworthy and autonomous coding product',status:'ACTIVE',
    progress:{done:0,total:4},needsApproval:[],changes:[],comments:[],
    nodes:[
      {key:'deliver',title:'Integrate product',objective:'Integrate',status:'BLOCKED',statusText:'Väntar',dependencies:['qa','docs'],needs:[],comments:[],evidenceRefs:[]},
      {key:'qa',title:'Verification',objective:'Verify',status:'RUNNING',statusText:'Pågår',dependencies:['foundation'],needs:[],comments:[],missionId:mission.id,evidenceRefs:[]},
      {key:'docs',title:'Documentation',objective:'Document',status:'READY',statusText:'Redo',dependencies:['foundation'],needs:[],comments:[],evidenceRefs:[]},
      {key:'foundation',title:'Gateway foundation',objective:'Build',status:'READY',statusText:'Redo',dependencies:[],needs:[],comments:[],evidenceRefs:[]},
    ],
  };
  await canvas('Intelligens Connect').click();
  const root=page.getByTestId('intuition-root');
  await root.waitFor();
  assert.match(await root.innerText(),/Create a trustworthy and autonomous coding product/);
  assert.equal(await page.getByTestId('gameboard-centered-logo').count(),1);
  assert.equal(await page.getByTestId('intuition-step').count(),4);
  // Preview does not fetch or start an experimental model job just by opening a goal.
  let workshopReads=0;
  let workshopWrites=0;
  await page.route('**/api/aura/workbench/develop*', route => {
    if(route.request().method()==='GET') workshopReads++;
    else workshopWrites++;
    return route.fulfill({json:{success:true,enabled:false,tasks:[{id:'fixture',spec:'Do not run'}],jobs:[]}});
  });
  await root.click();
  const workshopSummary=page.getByText('Verktygsverkstad (experiment)',{exact:true});
  await workshopSummary.waitFor();
  assert.equal(workshopReads,0);
  await workshopSummary.click();
  await page.getByTestId('tool-workshop').getByText(/Avstängd i förhandsversionen/).waitFor();
  assert.equal(await page.getByRole('button',{name:'Starta utveckling'}).count(),0);
  assert.equal(workshopReads,1);
  assert.equal(workshopWrites,0);
  await workshopSummary.click();
  await page.unroute('**/api/aura/workbench/develop*');
  // Enabled: the goal shows its role assignments and creates one with two different models.
  const created=[];
  let workshopModelsEnabled=true;
  await page.route('**/api/aura/workbench/develop**', route => {
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/develop/assignments')&&route.request().method()==='POST'){ created.push(route.request().postDataJSON()); return route.fulfill({json:{success:true,assignment:{id:'asg-x'}}}); }
    if(url.pathname.endsWith('/develop/assignments')) return route.fulfill({json:{success:true,enabled:true,assignments:[{id:'asg-1',stage:'DEBUG',round:2,task:{id:'clamp',spec:'x'},testsBy:'computer:codex-cli',codeBy:'chat:ChatGPT',auto:{tests:'codex-cli',code:null},lease:null,cases:4,lastFailure:{passed:3,total:4},note:'RangeError missing',updatedAt:'2026-12-18T10:00:00Z'}]}});
    return route.fulfill({json:{success:true,enabled:true,modelEnabled:workshopModelsEnabled,tasks:[{id:'fixture',spec:'Do not run'}],jobs:[]}});
  });
  await workshopSummary.click();
  const assignmentsBox=page.getByTestId('workshop-assignments');
  await assignmentsBox.getByText(/clamp · Felsöks · runda 2/).waitFor();
  assert.match(await assignmentsBox.innerText(),/dator: codex-cli \(4 fall\)/);
  await assignmentsBox.getByLabel('Uppgiftens id').fill('slugify');
  await assignmentsBox.getByLabel('Vad som ska byggas').fill('Export slugify(text): lowercase words joined by hyphens.');
  await assignmentsBox.getByLabel('Kod:').selectOption('codex-cli');
  await assignmentsBox.getByText(/olika modeller/).waitFor();
  assert.equal(await assignmentsBox.getByRole('button',{name:'Skapa uppdrag'}).isDisabled(),true);
  await assignmentsBox.getByLabel('Kod:').selectOption('claude-cli');
  page.once('dialog', d => d.accept());
  await assignmentsBox.getByRole('button',{name:'Skapa uppdrag'}).click();
  for(let i=0;i<100&&created.length===0;i++) await page.waitForTimeout(50);
  assert.deepEqual([created[0].task.id,created[0].roles],['slugify',{tests:'codex-cli',code:'claude-cli'}]);
  await workshopSummary.click();
  workshopModelsEnabled=false;
  await workshopSummary.click();
  await page.getByTestId('tool-workshop').getByText(/Verifieringsläge/).waitFor();
  assert.equal(await page.getByRole('button',{name:'Starta utveckling'}).count(),0);
  await assignmentsBox.getByLabel('Uppgiftens id').fill('review-only');
  await assignmentsBox.getByLabel('Vad som ska byggas').fill('Export a reviewed function that doubles a number.');
  assert.equal(await assignmentsBox.getByLabel('Tester:').locator('option').count(),1);
  assert.equal(await assignmentsBox.getByLabel('Kod:').locator('option').count(),1);
  await assignmentsBox.getByRole('button',{name:'Skapa uppdrag'}).click();
  for(let i=0;i<100&&created.length<2;i++) await page.waitForTimeout(50);
  assert.deepEqual([created[1].task.id,created[1].roles],['review-only',{tests:null,code:null}]);
  await workshopSummary.click();
  await page.unroute('**/api/aura/workbench/develop**');
  await page.getByRole('dialog',{name:'Deliver a validated gateway',exact:true}).getByRole('button',{name:'Stäng',exact:true}).click();
  passed('Tool workshop is lazy and off by default; model assignments need different models; review-only never requests models');

  assert.equal(await page.locator('[data-node-id="foundation"]').count(),1,'shared dependency only once');
  assert.equal(await page.locator('path.jaco-intuition-line[data-state="active"]').count(),2,'only real ancestry glows');
  assert.ok(await page.locator('path.jaco-intuition-line[data-state="pending"]').count()>0,'pending lines stay white');
  await page.getByTestId('strategy-board').evaluate(el=>el.scrollIntoView({block:'start'}));
  await screenshot('board-mission');
  const evolution=page.getByTestId('goal-evolution');
  await page.getByRole('button',{name:'Evolution',exact:true}).click();
  await evolution.getByText('Spara baslinje').click();
  await page.route('**/api/aura/workbench/autonomous-cycles',route=>route.fulfill({json:{
    success:true,schema:'jaco.autonomous-cycle-board/v1',source:'LOCAL_LEDGER',mode:'DETERMINISTIC_SIMULATION',
    summary:{cycles:12,reviewCasesPassed:100,reviewCasesExecuted:100}
  }}));
  await evolution.getByText('Läs labbrapport').click();
  await evolution.getByText(/100\/100/).waitFor();
  assert.equal(await page.getByTestId('goal-delta').innerText(),'0/4 → 0/4');
  await page.getByRole('button',{name:'Mission',exact:true}).click();
  const logo=await page.getByTestId('gameboard-centered-logo').boundingBox();
  const center=await root.boundingBox();
  assert.ok(Math.abs((logo.x+logo.width/2)-(center.x+center.width/2))<12,'intuition aligned with logo');
  await page.getByRole('button',{name:'Zooma in'}).click();
  await page.getByRole('button',{name:'Anpassa hela trädet'}).click();
  await page.locator('[data-node-id="qa"]').click();
  await page.getByRole('dialog',{name:'Verification'}).waitFor();
  await page.getByRole('button',{name:'Stäng',exact:true}).first().click();
  await page.getByRole('button',{name:'Minimera beroenden för Verification'}).click();
  assert.equal(await page.locator('[data-node-id="foundation"]').count(),1,'other parent still keeps shared dependency');
  await page.getByRole('button',{name:'Expandera beroenden för Verification'}).click();
  livePlan.nodes.find(n=>n.key==='qa').status='VERIFIED';
  livePlan.nodes.find(n=>n.key==='qa').evidenceRefs=['bus:real-verified-action'];
  livePlan.progress.done=1;
  livePlan.changes.push({at:new Date().toISOString(),reason:'Verified test revised the active path'});
  bus.event('NOVA_ACTION_RESULT',{missionId:mission.id,payload:{actionId:'graph-refresh',type:'repo-test',ok:true,verified:true,result:{exitCode:0}}});
  await page.locator('[data-node-id="qa"][data-status="verified"][data-evidence-count="1"]').waitFor({timeout:15000});
  assert.equal(await page.locator('path.jaco-intuition-line[data-state="active"]').count(),0);
  assert.ok(await page.locator('path.jaco-intuition-line[data-state="verified"]').count()>0);
  await evolution.getByText('0/4 → 1/4').waitFor();
  await page.getByRole('button',{name:'Evolution',exact:true}).click();
  await screenshot('board-evolution');
  await evolution.getByRole('button',{name:'Verification',exact:true}).click();
  await page.getByRole('dialog',{name:'Verification'}).waitFor();
  await page.getByRole('button',{name:'Stäng',exact:true}).first().click();
  passed('Graph receipt changes open the exact step while simulated cases never count');
  await page.getByTestId('gameboard-plan-history').locator('summary').click();
  await page.getByText('Verified test revised the active path').waitFor();
  await page.getByRole('button',{name:'Aktiv gren'}).click();
  assert.equal(await page.getByTestId('intuition-step').count(),0,'inactive branch filter cannot invent work');
  await page.getByRole('button',{name:'Aktiv gren'}).click();
  await canvas('Samtal').click();
  assert.equal(requests.some(r=>r.kind==='goal'),false,'the user journey must not silently start a new mission');
  passed('Simulated user validates live intuition, unique dependencies, blue activity, real receipts, zoom, collapse, replan and no phantom missions');

  {
  // A slow plan cannot block evidence or approvals, and outages must never look empty.
  const hashFixture='a'.repeat(64);
  linkReceiptsFixture=[{actionId:'action-gameboard-1',createdAt:'2026-01-01T10:00:00Z',type:'repo-edit',
    label:'Controlled write receipt',status:'DONE',verified:true,sha256:hashFixture,mandateId:'mandate-fixture',path:'example.ts',bytes:8}];
  operatorDecisionsFixture=[{id:'tool:fixture',kind:'TOOL',title:'Review fixture tool',risk:'LOW',reason:'Controlled approval',actions:['approve','deny']}];
  let releasePlanRead=null;
  holdPlanRead=reply=>{releasePlanRead=reply;};
  await canvas('Intelligens Connect').click();
  const receipts=page.getByTestId('gameboard-link-receipts');
  const approvalPanel=page.getByTestId('gameboard-approvals');
  const refreshBoard=page.getByTestId('strategy-board').locator('button[aria-label="Uppdatera"]');
  // Receipts and their ids are folded: the words are one step away, the hashes two.
  await receipts.getByText(hashFixture,{exact:true}).waitFor({state:'attached'});
  assert.equal(await receipts.getByText('Controlled write receipt').isVisible(),false);
  await page.getByRole('button',{name:'Bevis',exact:true}).click();
  await receipts.getByText('Controlled write receipt').waitFor();
  assert.equal(await receipts.getByText(hashFixture,{exact:true}).isVisible(),false);
  await receipts.getByText('Tekniska uppgifter').click();
  await receipts.getByText(hashFixture,{exact:true}).waitFor();
  await approvalPanel.getByText('Review fixture tool',{exact:true}).waitFor();
  assert.equal(await page.getByTestId('intuition-root').count(),0,'receipts and approvals rendered before the held plan');
  assert.equal(await receipts.getAttribute('data-feed-state'),'fresh');
  assert.equal(await approvalPanel.getAttribute('data-feed-state'),'fresh');
  assert.ok(releasePlanRead,'the browser requested the held plan');
  holdPlanRead=null;
  releasePlanRead();
  await page.getByTestId('intuition-root').waitFor();
  const overview=page.getByTestId('gameboard-overview');
  await overview.getByText('Review fixture tool').waitFor();
  assert.equal(await page.getByTestId('gameboard-money').getAttribute('data-known'),'false','no Stripe answer is unknown, never 0 kr');
  assert.doesNotMatch(await overview.innerText(),/0 kr|action-gameboard-1/);
  boardFeedDown=approvalFeedDown=true;
  await refreshBoard.click();
  await page.getByTestId('gameboard-link-receipts').and(page.locator('[data-feed-state="stale"]')).waitFor();
  await page.getByTestId('gameboard-approvals').and(page.locator('[data-feed-state="stale"]')).waitFor();
  assert.equal(await receipts.getByText(hashFixture,{exact:true}).count(),1);
  assert.equal(await receipts.getByText('mandate-fixture',{exact:true}).count(),1);
  assert.equal(await approvalPanel.getByText('Review fixture tool',{exact:true}).count(),1);
  assert.equal(await approvalPanel.getByRole('button').count(),0,'stale approvals are read-only');
  assert.equal(await receipts.getByText(/Inga kvitton från chattar/).count(),0);
  boardFeedDown=approvalFeedDown=false;
  linkReceiptsFixture=[];
  operatorDecisionsFixture=[];
  await refreshBoard.click();
  await receipts.getByText(/Inga kvitton från chattar/).waitFor();
  assert.equal(await receipts.getAttribute('data-feed-state'),'fresh');
  await approvalPanel.waitFor({state:'detached'});
  await canvas('Samtal').click();
  passed('Independent Gameboard feeds retain exact receipts and read-only approvals through transient errors');
  }
  bus.event('NOVA_ACTION_RESULT',{missionId:mission.id,payload:{actionId:'failed-test',type:'repo-test',ok:false,verified:true,error:'TEST_NEGATIVE_CONTROL',result:{exitCode:1}}});
  const failedSeq=bus.listEvents(1)[0].seq;
  await page.locator('[data-event-id="mission:'+failedSeq+'"][data-outcome="failed"]').waitFor();
  assert.equal(await page.locator('[data-event-id="mission:'+failedSeq+'"] .cognitive-proof[data-outcome="verified"]').count(),0);
  passed('A successful unverified step and a failing step cannot masquerade as verified');
  await page.getByRole('button',{name:'Vad har du upptäckt?',exact:true}).click();
  await page.getByRole('button',{name:'Skicka meddelande',exact:true}).click();
  await page.getByText('Testsvaret använder de observerade händelserna. Uppdraget fortsätter.',{exact:true}).waitFor();
  // A normal chat (operator 2026-11-24): the newest reply is the last message and is scrolled into view.
  const chatOrder=await page.evaluate(()=>{const log=document.querySelector('.cognitive-chat-scroll');const replies=[...log.querySelectorAll('.cognitive-assistant-message')];const last=replies.at(-1);const box=last.getBoundingClientRect(),view=log.getBoundingClientRect();return {lastText:last.textContent,visible:box.top<view.bottom&&box.bottom>view.top,atBottom:log.scrollHeight-log.scrollTop-log.clientHeight<80};});
  assert.match(chatOrder.lastText,/Testsvaret använder de observerade händelserna/,'the newest reply is at the bottom');
  assert.equal(chatOrder.visible,true,'the newest reply is scrolled into view');
  assert.equal(chatOrder.atBottom,true,'the chat follows the newest reply');
  assert.equal(requests.filter(r=>r.kind==='goal').length,0);
  assert.equal(requests.at(-1).body.interactionMode,'action');
  const context=requests.at(-1).body.ragContext.find(r=>r.source==='jaco://current-work').content;
  assert.equal(context.mission.id,mission.id);assert.ok(context.events.some(e=>e.outcome==='failed'));
  assert.equal(bus.listMissions(10).length,1);
  passed('A question receives observed run context and does not restart or replace the mission');
  bus.event('NOVA_ACTION_RESULT',{missionId:mission.id,payload:{actionId:'pass-test',type:'repo-test',ok:true,verified:true,result:{path:'example.ts',exitCode:0}}});
  const passedSeq=bus.listEvents(1)[0].seq;
  const verifiedSelector='[data-event-id="mission:'+passedSeq+'"]';
  await page.locator(verifiedSelector+'[data-outcome="verified"]').waitFor();
  // Controlled real React + SSE transport with synthetic mission fixtures: verify
  // that the canonical Aura Live stage renders several actual bus action types.
  await canvas('Arbete').click();
  await page.getByTestId('aura-live-tool-surfaces').waitFor();
  await page.locator('[data-surface="code"] .aura-live-tool-kind').getByText('repo-read').waitFor();
  await page.locator('[data-surface="tests"] .aura-live-tool-kind').getByText('repo-test').waitFor();
  await page.locator('[data-surface="tests"] .aura-live-tool-status[data-outcome="VERIFIED"]').waitFor();
  await page.locator('[data-surface="tests"] .aura-live-tool-details').waitFor();
  passed('Canonical Aura Live projects concurrent code and test tool receipts without new agent execution');
  await canvas('Samtal').click();
  await screenshot('cognitive-workspace-live');
  await page.locator(verifiedSelector).getByRole('button',{name:/^(Visa bevis|Show evidence)$/}).click();
  const selectedEvidence=page.getByRole('region',{name:/^(Valt bevis|Selected evidence)$/});
  await selectedEvidence.waitFor();
  assert.match(await selectedEvidence.innerText(),/Sparad uppdragshistorik|Saved mission history/,
    'only the persisted mission receipt may be reported as durable evidence');
  await screenshot('cognitive-workspace-evidence');
  passed('Evidence opens beside the conversation and identifies its durable source');
  await canvas('Samtal').click();
  await page.locator('[data-event-id="mission:3"]').getByRole('button',{name:'example.ts'}).click();
  await page.locator('.monaco-editor').first().waitFor({timeout:15000});
  const editorNode=await page.locator('.monaco-editor').first().elementHandle();
  passed('An event opens the real, deferred Monaco editor for its referenced file');
  await canvas('Förhandsvisa').click();await page.getByRole('button',{name:'preview.html',exact:true}).click();
  assert.equal(await editorNode.evaluate(node=>node.isConnected),true,'retain the initialized editor across contextual views');
  await page.frameLocator('iframe').getByRole('heading',{name:'Isolerad förhandsvisning'}).waitFor();
  assert.equal(await page.frameLocator('iframe').locator('#boundary').innerText(),'isolated');
  assert.equal(await page.evaluate(()=>document.body.dataset.changed||null),null);
  passed('HTML preview runs in an isolated origin and cannot mutate the IDE');
  code['preview.html']=code['preview.html'].replace('Isolerad förhandsvisning','Ny observerad version');
  bus.event('NOVA_ACTION_RESULT',{missionId:mission.id,payload:{actionId:'write-preview',type:'repo-write',ok:true,verified:true,result:{path:'preview.html'}}});
  await page.frameLocator('iframe').getByRole('heading',{name:'Ny observerad version'}).waitFor();
  passed('An observed file write updates the open preview without reopening it');
  await canvas('Kod').click();
  await page.locator('.cognitive-file-tabs').getByRole('button',{name:'example.ts',exact:true}).click();
  await page.locator('.monaco-editor textarea').focus();await page.keyboard.press('Control+KeyA');
  await page.keyboard.insertText('export const userDraft = "keep";');
  await page.waitForFunction(()=>document.querySelector('.monaco-editor .view-lines')?.textContent.includes('userDraft'));
  code['example.ts']='export const serverVersion = true;\n';
  bus.event('NOVA_ACTION_RESULT',{missionId:mission.id,payload:{actionId:'write-code',type:'repo-write',ok:true,verified:true,result:{path:'example.ts'}}});
  await page.getByText('Filen ändrades i arbetsytan. Ditt utkast finns kvar.',{exact:false}).waitFor();
  assert.ok((await page.locator('.monaco-editor .view-lines').innerText()).includes('userDraft'));
  await page.getByRole('button',{name:'Spara',exact:true}).click();
  await page.getByText('Filen ändrades på disken. Läs in den igen innan du sparar.',{exact:true}).waitFor();
  assert.equal(code['example.ts'],'export const serverVersion = true;\n');
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Läs in senaste versionen',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.monaco-editor .view-lines')?.textContent.includes('serverVersion'));
  passed('A live file update preserves a dirty draft, rejects a conflicting save and requires explicit reload');
  await canvas('Samtal').click();await input().fill('Ett bevarat utkast');
  blockLive=true;for(const response of liveResponses)response.end();
  // The status line follows the chosen language; this page runs in Swedish.
  await page.getByRole('status').filter({hasText:'Anslutningen behöver återställas'}).waitFor({timeout:12000});
  assert.equal(await input().inputValue(),'Ett bevarat utkast');
  blockLive=false;
  await page.getByRole('status').filter({hasText:'Arbetar'}).waitFor({timeout:15000});
  assert.equal(await page.locator(verifiedSelector).count(),1);
  passed('Live connection interruption preserves the draft, exposes uncertainty and reconnects without duplicates');
  await portraitTrigger.click();
  await portrait.locator('p[data-tone="active"]').filter({hasText:'Arbetar'}).waitFor();
  await portrait.getByRole('button',{name:'Stäng Aura',exact:true}).click();
  await portrait.waitFor({state:'detached'});
  assert.equal(await input().inputValue(),'Ett bevarat utkast');
  assert.equal(bus.listMissions(30).find(item=>item.id===mission.id).status,'ACTIVE');
  passed('Aura portrait reflects active work and dismissal preserves the running mission');
  for(const response of liveResponses)response.end();
  bus.close();bus=new DurableMissionBus(directory);chat=createAuraChatSession(bus);
  await page.reload({waitUntil:'networkidle'});
  await page.locator(verifiedSelector).waitFor({state:'attached'});
  assert.equal(await page.locator('.cognitive-chat-scroll '+verifiedSelector).count(),0,
    'replayed execution logs remain out of the readable chat');
  await page.getByTestId('jaco-chat-diagnostics').locator('summary').first().click();
  await page.locator('.cognitive-background-events > summary').click();
  await page.locator(verifiedSelector).waitFor();
  assert.equal(await page.locator(verifiedSelector).count(),1);
  await page.getByText('Testsvaret använder de observerade händelserna. Uppdraget fortsätter.',{exact:true}).waitFor();
  passed('A store restart replays durable diagnostics and the visible saved encrypted conversation');
  liteAck=true;
  await input().fill('Testa ett Lite-uppdrag');
  assert.equal(await page.getByTestId('jaco-run-mode-status').getAttribute('data-run-mode'),'autonomous');
  assert.equal(await page.getByTestId('jaco-run-mode-toggle').count(),0);
  await page.getByRole('button',{name:'Ge uppdrag',exact:true}).click();
  await page.getByText('Uppdraget är registrerat. Planering och resultat visas här när runtime rapporterar dem.',{exact:true}).waitFor();
  await page.waitForFunction(()=>/Helt självständig|Full Autonomous/.test(document.querySelector('[data-testid="jaco-run-mode-status"]')?.textContent||''));
  await input().fill('Förklara uppdragets status');
  assert.equal(await page.getByTestId('jaco-chat-send').isEnabled(),true,'chat is still available in Full Autonomous while the mission runs');
  assert.equal(requests.filter(r=>r.kind==='goal').length,1);
  passed('Lite mission acknowledgements are accepted without claiming completed work');
  rejectGoal=true;await input().fill('Detta ska inte registreras');
  assert.equal(await page.getByTestId('jaco-run-mode-status').getAttribute('data-run-mode'),'autonomous');
  assert.equal(await page.getByTestId('jaco-run-mode-toggle').count(),0);
  await page.getByRole('button',{name:'Ge uppdrag',exact:true}).click();
  await page.getByText('Uppdragets registrering kunde inte bekräftas: TEST_GOAL_REJECTED',{exact:true}).waitFor();
  assert.equal(bus.listMissions(10).length,2);assert.equal(await input().inputValue(),'Detta ska inte registreras');
  passed('Rejected goal creation keeps the request text and never creates a false activation message');
  await page.setViewportSize({width:393,height:852});
  await canvas('Arbete').click();
  const follow=page.getByRole('button',{name:'Följ nytt arbete',exact:true});
  if(await follow.count())await follow.click();
  bus.event('NOVA_ACTION_RESULT',{missionId:mission.id,payload:{actionId:'stage-html',type:'repo-write',ok:true,verified:true,result:{path:'preview.html'}}});
  const stage=page.getByTestId('aura-live-stage');
  await stage.getByRole('button',{name:'Redigera arbetskopia',exact:true}).click();
  const htmlDraft=stage.getByRole('textbox',{name:'Redigera HTML-arbetskopia',exact:true});
  await htmlDraft.fill('<h1>Min bevarade arbetskopia</h1>');
  assert.equal(await follow.getAttribute('aria-pressed'),'true','editing explicitly holds the current material');
  await canvas('Samtal').click();await canvas('Arbete').click();
  assert.equal(await follow.getAttribute('aria-pressed'),'true','mobile focus changes must preserve pin');
  assert.equal(await htmlDraft.inputValue(),'<h1>Min bevarade arbetskopia</h1>');
  bus.event('NOVA_ACTION_RESULT',{missionId:mission.id,payload:{actionId:'new-result',type:'repo-test',ok:true,verified:true,result:{exitCode:0}}});
  const newest=bus.listEvents(1)[0];
  await page.locator('[data-event-id="mission:'+newest.seq+'"]').waitFor({state:'attached'});
  assert.equal(await htmlDraft.inputValue(),'<h1>Min bevarade arbetskopia</h1>');
  passed('Inline editing holds material and mobile conversation switching preserves the pin and draft');
  await follow.click();
  bus.event('NOVA_ACTION_RESULT',{missionId:mission.id,payload:{actionId:'missing-html',type:'repo-write',ok:true,verified:true,result:{path:'missing.html'}}});
  await stage.getByRole('heading',{name:'Förhandsvisningen kunde inte öppnas'}).waitFor();
  assert.equal(await stage.getByText('Öppnar den verifierade projektfilen…',{exact:true}).count(),0);
  code['missing.html']='<h1>Filen finns nu</h1>';
  await stage.getByRole('button',{name:'Försök läsa filen igen'}).click();
  await stage.frameLocator('iframe').getByRole('heading',{name:'Filen finns nu'}).waitFor();
  assert.equal(await page.getByText('Aura behöver hjälp för att fortsätta',{exact:true}).count(),0,'a repaired file read cannot leave a stale global failure');
  passed('Missing material exposes an actionable error and retry reads the real file instead of spinning forever');
  await screenshot('aura-stage-hardened-mobile');
  // Controlled receipt fixture: exercise the actual installed xterm renderer,
  // without submitting a shell command or claiming agent execution.
  await page.setViewportSize({width:1440,height:960});
  await canvas('Kod').click();
  const terminalDock=page.locator('.cognitive-terminal-dock');
  if(!await terminalDock.isVisible())await page.getByRole('button',{name:'Öppna terminal och detaljer',exact:true}).click();
  await terminalDock.getByRole('button',{name:'TERMINAL',exact:true}).click();
  await page.getByTestId('terminal-receipts-toggle').click();
  const receipts=page.getByTestId('receipt-terminal');
  await receipts.locator('.xterm-screen').waitFor();
  bus.event('NOVA_ACTION_RESULT',{missionId:mission.id,payload:{actionId:'receipt-fixture',type:'shell',command:'fixture-only',ok:true,verified:true,result:{stdout:'JACO_RECEIPT_FIXTURE',exitCode:0}}});
  await receipts.getByText('JACO_RECEIPT_FIXTURE',{exact:false}).first().waitFor({state:'attached',timeout:15000});
  assert.equal(await receipts.getAttribute('data-renderer'),'xterm');
  await screenshot('aura-xterm-desktop');
  await page.setViewportSize({width:393,height:852});
  await receipts.locator('.xterm-screen').waitFor();
  assert.equal(await page.getByTestId('terminal-receipts-toggle').isEnabled(),true);
  await screenshot('aura-xterm-mobile');
  await page.getByTestId('terminal-receipts-toggle').click();
  assert.equal(await receipts.count(),0,'dismissal disposes the terminal component');
  passed('Actual xterm renders a controlled command receipt at desktop and mobile viewport without changing command authority');
  // The human-readable live terminal moves to its own reversible GUI window.
  const liveTerminalToggle=page.getByTestId('aura-live-terminal-toggle');
  await liveTerminalToggle.click();
  const liveTerminal=page.getByTestId('aura-live-terminal-window');
  await liveTerminal.waitFor({state:'visible'});
  assert.equal(await page.locator('.aura-live-stage .aura-terminal').count(),0,
    'the original AuraTerminal is no longer embedded in Live Stage');
  assert.equal(await liveTerminal.getByRole('tab',{name:/Vad Aura gör|What Aura is doing/}).getAttribute('aria-selected'),'true');
  assert.equal(await liveTerminal.getByText('JACO_RECEIPT_FIXTURE',{exact:false}).count(),0,
    'human narration must not leak terminal stdout');
  await liveTerminal.getByRole('tab',{name:/Kommandon|Commands/}).click();
  await liveTerminal.getByText('JACO_RECEIPT_FIXTURE',{exact:false}).first().waitFor({state:'visible'});
  await liveTerminal.getByRole('tab',{name:/Vad Aura gör|What Aura is doing/}).click();
  const liveBox=await liveTerminal.boundingBox();
  assert.ok(liveBox && liveBox.x >= 0 && liveBox.x + liveBox.width <= 393,
    'the live terminal must fit the mobile viewport');
  await liveTerminal.getByRole('button',{name:/Stäng live-terminalen|Close live terminal/}).click();
  assert.equal(await liveTerminal.count(),0);
  assert.equal(await liveTerminalToggle.getAttribute('aria-expanded'),'false');
  passed('Live Terminal opens on mobile, isolates human narration from command receipts and dismisses without stopping Aura');

  await page.evaluate(() => {
    window.auraSpokenReplies = [];
    window.SpeechRecognition = class {
      start() { queueMicrotask(() => { this.onresult({results:[[{transcript:'Kan du svara i JACO?'}]]}); this.onend(); }); }
      abort() {}
    };
    Object.defineProperty(window, 'speechSynthesis', {configurable:true,value:{
      speak(reply) { window.auraSpokenReplies.push(reply.text); window.auraCurrentReply=reply; reply.onstart?.(); },
      cancel() {},
    }});
  });
  await portraitTrigger.click();
  await portrait.getByRole('button',{name:'Läs upp svar'}).click();
  const portraitInput=portrait.getByRole('textbox',{name:'Meddelande till Aura'});
  await portraitInput.fill('Hej Aura.');
  await portrait.getByRole('button',{name:'Diktera'}).click();
  assert.equal(await portraitInput.inputValue(),'Hej Aura. Kan du svara i JACO?');
  const previousChatRequests=requests.filter(request=>request.kind==='chat').length;
  const previousVoiceRequests=requests.filter(request=>request.kind==='voice').length;
  voiceAudio=true;
  await portrait.getByRole('button',{name:'Skicka',exact:true}).click();
  for(let waited=0;requests.filter(request=>request.kind==='voice').length===previousVoiceRequests;waited+=100){
    assert.ok(waited<15000,'the reply is sent to the voice service');
    await page.waitForTimeout(100);
  }
  assert.equal(requests.filter(request=>request.kind==='chat').length,previousChatRequests+1);
  assert.equal(requests.filter(request=>request.kind==='voice').at(-1).body.text,'Testsvaret använder de observerade händelserna. Uppdraget fortsätter.');
  // Voice reply still flows with the avatar off: no canvas, no portrait model,
  // and the spoken reply is delivered through the controlled speech adapter.
  assert.equal(await portrait.locator('canvas').count(),0,'voice works without a portrait canvas');
  await portrait.locator('[data-avatar="off"]').waitFor();
  voiceAudio=false;
  const voiceRequestsAfterReply=requests.filter(request=>request.kind==='voice').length;
  passed('Controlled speech reply is delivered with the avatar off and no fallback model');
  await portrait.getByRole('button',{name:'Stäng Aura',exact:true}).click();
  passed('Portrait dictation uses the canonical chat and reads its new reply with a controlled speech adapter');
  // A browser engine may report an error without an end event. Late callbacks
  // from that abandoned recording must never modify the shared draft.
  await page.evaluate(()=>{
    window.SpeechRecognition=class {
      start(){window.auraTestRecording=this;}
      abort(){window.auraTestAbortCount=(window.auraTestAbortCount||0)+1;}
    };
    window.auraTestAbortCount=0;
  });
  await portraitTrigger.click();
  await portraitInput.fill('Behåll detta utkast');
  await portrait.getByRole('button',{name:'Diktera',exact:true}).click();
  await portrait.getByRole('button',{name:'Sluta lyssna',exact:true}).waitFor();
  assert.equal(await portrait.getByRole('button',{name:'Läs upp svar'}).isDisabled(),true,'reader cannot be enabled during recording');
  await page.evaluate(()=>window.auraTestRecording.onerror());
  await portrait.getByRole('button',{name:'Diktera',exact:true}).waitFor();
  await portrait.getByText('Röstfunktionen kunde inte användas.',{exact:false}).waitFor();
  await page.evaluate(()=>window.auraTestRecording.onresult({results:[[{transcript:'STALE_CALLBACK'}]]}));
  assert.equal(await portraitInput.inputValue(),'Behåll detta utkast');
  await portrait.getByRole('button',{name:'Diktera',exact:true}).click();
  assert.equal(await portrait.getByRole('button',{name:'Sluta lyssna',exact:true}).getAttribute('aria-pressed'),'true');
  await portrait.getByRole('button',{name:'Stäng Aura',exact:true}).click();
  await portrait.waitFor({state:'detached'});
  await page.evaluate(()=>window.auraTestRecording.onresult({results:[[{transcript:'AFTER_CLOSE'}]]}));
  await canvas('Samtal').click();
  assert.equal(await input().inputValue(),'Behåll detta utkast');
  assert.ok(await page.evaluate(()=>window.auraTestAbortCount>=2),'failed and dismissed recordings were aborted');
  assert.equal(requests.filter(request=>request.kind==='voice').length,voiceRequestsAfterReply,'reopening does not replay history');
  passed('Speech errors and dismissal revoke recording callbacks without changing the shared draft');
  // Intelligence Connected: isolate the last interaction from the previous draft.
  rejectGoal=false;liteAck=false;blockSession=false;
  await page.setViewportSize({width:1440,height:900});
  await page.goto(base,{waitUntil:'networkidle'});
  let attempts=0;
  const unavailable=route=>{
    attempts++;
    return route.fulfill({status:503,json:{success:false,error:'UNKNOWN'}});
  };
  const submitMission=page.getByRole('button',{name:'Ge uppdrag',exact:true});
  await page.route('**/api/aura/workbench/start-goal',unavailable);
  await input().fill('Kontrollera ett okänt svar');
  await submitMission.click();
  const warning=page.getByTestId('goal-recovery');
  await warning.waitFor();
  await page.reload({waitUntil:'networkidle'});
  await warning.getByRole('button',{name:'Kontrollera kvittens'}).click();
  await warning.getByText(/Ingen kvittens hittades/).waitFor();
  await input().fill('Kontrollera ett okänt svar');
  await submitMission.click();
  await page.getByText(/Uppdragets registrering kunde inte bekräftas: Kvittens saknas/).last().waitFor();
  await warning.getByRole('button',{name:/Jag har kontrollerat/}).click();
  assert.equal(attempts,1);
  await page.unroute('**/api/aura/workbench/start-goal',unavailable);
  passed('Unknown receipt survives reload and prevents another POST until explicitly cleared');
  await page.route('**/api/aura/workbench/start-goal',route=>route.fulfill({json:{
    success:true,goal:{id:'blocked-model'},modelBlocker:'MODEL_CHANGED'
  }}),{times:1});
  await input().fill('Kontrollera modellen');
  await page.getByRole('button',{name:'Ge uppdrag',exact:true}).click();
  await page.getByText(/Kontrollera modellvalet i Desktop/).waitFor({timeout:8000});
  passed('Saved mission with blocked model requests attention');
  lost=true;
  const beforeHandoff=requests.filter(r=>r.kind==='goal').length;
  await input().fill('Granska modulen och testa den?');
  assert.equal(await page.getByTestId('ic-route').count(),0);
  await input().fill('Granska modulen och testa den');
  assert.equal(await page.getByTestId('jaco-chat-send').getAttribute('data-handoff'),'true','no switch has to be turned on first');
  await screenshot('intelligence-connected');
  await input().press('Enter');
  const receipt=page.getByTestId('ic-receipt').filter({hasNotText:'blocked-model'}).last();
  await receipt.waitFor();
  await screenshot('intelligence-receipt');
  const linkedId=await receipt.locator('code').innerText();
  assert.equal(admissions.length,1);
  assert.equal(requests.filter(r=>r.kind==='goal').at(-1).body.receiptRecovery,true);
  assert.equal(bus.getMission(linkedId).goal,'Granska modulen och testa den');
  assert.ok(requests.filter(r=>r.kind==='goal').at(-1).body.requestId);
  await page.close();
  // Controlled worker, real SQLite ticket and receipt, no provider or live model.
  const worker='ic-review';
  bus.registerWorker(worker,['ic-check']);
  bus.enqueueTicket({missionId:linkedId,capability:'ic-check',title:'Check saved module'});
  const job=bus.claimNext(worker,['ic-check']);
  assert.equal(job.missionId,linkedId);
  bus.start(job.id,worker,job.leaseToken);
  const digest=crypto.createHash('sha256').update(code['example.ts']).digest('hex');
  bus.complete(job.id,worker,job.leaseToken,{result:{digest},evidence:[{sha256:digest}]});
  assert.equal(bus.getMission(linkedId).status,'DONE');
  livePlan={id:'ic-new-graph',strategicGoalId:linkedId,title:'Modul',objective:'Granska modulen och testa den',
    status:'VERIFIED',progress:{done:1,total:1},needsApproval:[],comments:[],changes:[],
    nodes:[{key:'test',title:'Granska',objective:'Granska',status:'VERIFIED',statusText:'Klar',dependencies:[],needs:[],comments:[],evidenceRefs:[digest]}]};
  const reopened=await browser.newPage({viewport:{width:1440,height:900}});
  await reopened.goto(base,{waitUntil:'networkidle'});
  await reopened.getByTestId('ic-receipt').filter({hasText:linkedId}).getByRole('button').click({timeout:8000});
  await reopened.getByTestId('plan-tree').waitFor({timeout:8000});
  assert.equal(requests.filter(r=>r.kind==='goal').length,beforeHandoff+1);
  await reopened.close();
  passed('Intelligence Connected preserves the receipt across chat closure without resending');
  assert.deepEqual(errors,[], 'no unexpected uncaught app/browser errors');
  if(expectedEditorCancels.length) console.log('Monaco disposal cancellations observed: '+expectedEditorCancels.length);
  const report={status:'PASS',checks:results.length,browser:browser.version(),observedAt:new Date().toISOString(),scope:'Controlled UI integration; no inference, Android or operator runtime execution',clientIndexSha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(clientDist,'index.html'))).digest('hex'),results};
  console.log(JSON.stringify(report,null,2));
  if(process.env.JACO_UI_SCREENSHOTS){
    fs.writeFileSync(path.join(process.env.JACO_UI_SCREENSHOTS,'cognitive-workspace-verification.json'),JSON.stringify(report,null,2)+'\n');
    fs.rmSync(path.join(process.env.JACO_UI_SCREENSHOTS,'cognitive-test-failure.png'),{force:true});
  }
}catch(error){
  if(!page.isClosed() && process.env.JACO_UI_SCREENSHOTS)await screenshot('cognitive-test-failure');
  console.error(error);process.exitCode=1;
}finally {
  await browser.close();for(const response of liveResponses)response.end();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));bus.close();fs.rmSync(directory,{recursive:true,force:true});
}
