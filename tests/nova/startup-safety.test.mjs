import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { configuration, definitions, serviceEnvironment, activate, runtimeDirectory, tunnelCommandMatches, pendingProcess,renameWithRetry, ollamaExecutable, resolveServicePorts, readResolvedPorts, waitReady, inspectStaticUi, provisionLocalStartupCredential } from '../../agents/lib/local-stack.mjs';
const IDENTITY="app.get('/api/runtime/identity',()=>{});";
function fixture(t, env = {}) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-start-test-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,'server.ts'),IDENTITY);
 fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({version:'9.8.7'}));
 fs.mkdirSync(path.join(root,'dist'));fs.writeFileSync(path.join(root,'dist/server.cjs'),'');fs.writeFileSync(path.join(root,'dist/index.html'),'');
 return configuration(root,{JACO_RUNTIME_DIR:root,JACO_GATEWAY_TOKEN:'test-only-token-with-24-characters',JACO_MODEL_PROVIDER:'fixture',...env});
}
test('installed Workplace and Core inherit separate writable agent state', t => {
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-user-state-'));
 t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const installed={JACO_INSTALLED:'1',JACO_DATA_DIR:data};
 const c=fixture(t,installed);
 const workplace=serviceEnvironment(c,'workplace');
 assert.equal(workplace.SEER_STATE_DIR,path.join(data,'.agent-state','seer'));
 assert.equal(workplace.JACO_MEMORY_DIR,path.join(data,'.jaco','memory','seer'));
 assert.equal(workplace.NOVA_STATE_DIR,path.join(data,'.agent-state','nova'));
 assert.equal(serviceEnvironment(c,'runtime').NOVA_STATE_DIR,workplace.NOVA_STATE_DIR);
 assert.equal(workplace.JACO_CDP_ACTION_DIR,path.join(workplace.NOVA_STATE_DIR,'cdp-actions'));
 const external=path.join(data,'older-custom-seer');
 const custom=fixture(t,{...installed,SEER_STATE_DIR:external});
 assert.equal(custom.env.SEER_STATE_DIR,external);
 assert.equal(custom.env.JACO_MEMORY_DIR,path.join(external,'memory'));
 for (const key of ['SEER_STATE_DIR','JACO_MEMORY_DIR','NOVA_STATE_DIR','JACO_CDP_ACTION_DIR']) {
   assert.throws(()=>configuration(c.root,{...installed,[key]:path.join(c.root,'.bad')}),new RegExp(`INSTALLED_STATE_PATH_OUTSIDE_PACKAGE_REQUIRED:${key}`));
 }
 assert.throws(()=>fixture(t,{JACO_INSTALLED:'1'}),/INSTALLED_STATE_PATH_OUTSIDE_PACKAGE_REQUIRED:JACO_DATA_DIR/);
 assert.equal(fixture(t).env.SEER_STATE_DIR,undefined);
});

test('validates ports and preserves spending authorization',t=>{
 assert.throws(()=>fixture(t,{PORT:'invalid'}),/INVALID_PORT:PORT/);
 const c=fixture(t,{PORT:'33123',JACO_ALLOW_PAID_MODELS:'0'});
 assert.equal(c.env.JACO_RUNTIME_URL,'http://127.0.0.1:33123');
 assert.equal(c.env.JACO_ALLOW_PAID_MODELS,'0');
 assert.equal(c.env.HOST,'127.0.0.1');
});
test('runtime discovery survives renamed directories and resolves relative paths from installation root',t=>{
 const c=fixture(t),child=path.join(c.root,'Runtime with spaces');fs.mkdirSync(child);
 fs.renameSync(path.join(c.root,'server.ts'),path.join(child,'server.ts'));
 fs.writeFileSync(path.join(child,'package.json'),JSON.stringify({version:'10.2.0'}));
 assert.equal(runtimeDirectory(c.root),child);
 const moved=configuration(c.root,{JACO_RUNTIME_DIR:'Runtime with spaces'});
 assert.equal(moved.runtime,child);assert.equal(moved.version,'10.2.0');
 fs.mkdirSync(path.join(c.root,'other'));fs.writeFileSync(path.join(c.root,'other/server.ts'),IDENTITY);fs.writeFileSync(path.join(c.root,'other/package.json'),'{}');
 assert.throws(()=>runtimeDirectory(c.root),/AMBIGUOUS/);
});
test('a server.ts without the identity route is not a runtime, so the legacy root app is skipped',t=>{
 const c=fixture(t),child=path.join(c.root,'Runtime');fs.mkdirSync(child);
 fs.writeFileSync(path.join(c.root,'server.ts'),'// legacy app');
 fs.writeFileSync(path.join(child,'server.ts'),IDENTITY);fs.writeFileSync(path.join(child,'package.json'),'{}');
 assert.equal(runtimeDirectory(c.root),child);
});
test('inherited configuration wins and configured listener ports are propagated',t=>{
 const c=fixture(t);fs.writeFileSync(path.join(c.root,'.env'),'PORT=34000\nCDP_PORT=9400\nJACO_ALLOW_PAID_MODELS=0\n');
 const next=configuration(c.root,{PORT:'34001',JACO_ENABLE_CDP:'1',JACO_RUNTIME_DIR:c.root});
 assert.equal(next.ports.runtime,34001);assert.equal(next.ports.chrome,9400);assert.equal(next.env.CDP_PORT,'9400');
 assert.equal(next.env.NOVA_BRIDGE_URL,next.env.JACO_NOVA_URL);assert.equal(next.env.JACO_ALLOW_PAID_MODELS,'0');
 assert.throws(()=>configuration(c.root,{PORT:'2995',JACO_RUNTIME_DIR:c.root}),/DUPLICATE_LISTENER_PORT/);
});
test('production mode requires both artifacts and sets production environment',t=>{
 const c=fixture(t,{JACO_START_MODE:'production'});
 assert.equal(c.production,true);assert.equal(serviceEnvironment(c,'runtime').NODE_ENV,'production');
 fs.unlinkSync(path.join(c.runtime,'dist/index.html'));
 assert.throws(()=>configuration(c.root,{JACO_RUNTIME_DIR:c.root,JACO_START_MODE:'production'}),/PRODUCTION_BUILD_REQUIRED/);
});
test('tunnel adoption requires exact configuration argument',()=>{
 const file=path.resolve('logs/cloudflared-config.yml');
 assert.equal(tunnelCommandMatches('cloudflared.exe tunnel --config "'+file+'" run',file),true);
 assert.equal(tunnelCommandMatches('cloudflared.exe tunnel --config "'+file+'.other" run',file),false);
 assert.equal(tunnelCommandMatches('cloudflared.exe tunnel --url "'+file+'" run',file),false);
});
test('withholds payment and publication secrets while preserving runtime models and state root',t=>{
 const c=fixture(t,{STRIPE_SECRET_KEY:'fixture',GITHUB_TOKEN:'fixture',CLOUDFLARE_API_TOKEN:'fixture',OLLAMA_API_KEY:'model',HUGGINGFACE_TOKEN:'hf',JACO_WORKSPACE_ROOT:'wrong'});
 const e=serviceEnvironment(c,'runtime');
 for(const k of ['STRIPE_SECRET_KEY','GITHUB_TOKEN','CLOUDFLARE_API_TOKEN'])assert.equal(e[k],'');
 assert.equal(e.OLLAMA_API_KEY,'model');assert.equal(e.HUGGINGFACE_TOKEN,'hf');assert.equal(e.JACO_WORKSPACE_ROOT,undefined);
 assert.equal(serviceEnvironment(c,'workplace').HUGGINGFACE_TOKEN,'');
});
test('canonical local startup provisions a private internal credential only when missing',t=>{
 const c=fixture(t,{JACO_GATEWAY_TOKEN:'',GATEWAY_TOKEN:''});
 const file=path.join(c.root,'.env');
 assert.equal(fs.existsSync(file),false,'configuration/status must remain read-only');
 assert.equal(c.env.GATEWAY_TOKEN,'');
 const first=provisionLocalStartupCredential(c);
 assert.deepEqual(first,{provisioned:true});
 assert.match(c.env.GATEWAY_TOKEN,/^[a-f0-9]{64}$/);
 assert.equal(c.env.JACO_GATEWAY_TOKEN,c.env.GATEWAY_TOKEN);
 assert.equal(c.env.SEER_TOKEN,c.env.GATEWAY_TOKEN);
 assert.equal(fs.existsSync(file),true);
 const text=fs.readFileSync(file,'utf8');
 assert.match(text,/^JACO_GATEWAY_TOKEN=[a-f0-9]{64}\n$/);
 assert.deepEqual(provisionLocalStartupCredential(c),{provisioned:false});
 assert.equal(fs.readFileSync(file,'utf8'),text,'already provisioned token is never rotated');
});
test('explicit invalid credential is not silently replaced and valid one remains untouched',t=>{
 const bad=fixture(t,{JACO_GATEWAY_TOKEN:'short'});
 assert.throws(()=>provisionLocalStartupCredential(bad),/GATEWAY_TOKEN_REQUIRED_MIN_24/);
 assert.equal(fs.existsSync(path.join(bad.root,'.env')),false);
 const ok=fixture(t),before=ok.env.GATEWAY_TOKEN;
 assert.deepEqual(provisionLocalStartupCredential(ok),{provisioned:false});
 assert.equal(ok.env.GATEWAY_TOKEN,before);
 assert.equal(fs.existsSync(path.join(ok.root,'.env')),false);
});
test('emergency latch prevents all startup effects',async t=>{
 const c=fixture(t);fs.writeFileSync(path.join(c.root,'.jaco-emergency-stop.json'),'{}');
 await assert.rejects(activate(c),/EMERGENCY_STOP_ACTIVE/);assert.equal(fs.existsSync(path.join(c.root,'logs')),false);
});
test('cannot steal a live startup lock',async t=>{
 const c=fixture(t);const dir=path.join(c.root,'logs/startup');fs.mkdirSync(dir,{recursive:true});
 const lock=path.join(dir,'startup.lock');fs.writeFileSync(lock,String(process.pid));
 await assert.rejects(activate(c),/STARTUP_ALREADY_IN_PROGRESS/);assert.equal(fs.readFileSync(lock,'utf8'),String(process.pid));
});
test('pending service process requires a matching creation time, not just a PID',{skip:process.platform!=='win32'},t=>{
 const c=fixture(t),dir=path.join(c.root,'logs/startup');fs.mkdirSync(dir,{recursive:true});
 const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`(Get-CimInstance Win32_Process -Filter "ProcessId=${process.pid}").CreationDate.ToUniversalTime().ToString('o')`],{encoding:'utf8',windowsHide:true,timeout:15000});
 assert.equal(result.status,0,result.stderr);assert.ok(result.stdout.trim());
 const file=path.join(dir,'runtime.process.json');fs.writeFileSync(file,JSON.stringify({pid:process.pid,birth:result.stdout.trim()}));
 assert.equal(pendingProcess(c,'runtime'),process.pid);
 fs.writeFileSync(file,JSON.stringify({pid:process.pid}));
 assert.throws(()=>pendingProcess(c,'runtime'),/PROCESS_OWNER_NOT_VERIFIED/);
 // A reused PID: the recorded process has ended, so the record is dropped instead of blocking every later start.
 fs.writeFileSync(file,JSON.stringify({pid:process.pid,birth:'2020-01-01T00:00:00.0000000Z'}));
 assert.equal(pendingProcess(c,'runtime'),null);assert.equal(fs.existsSync(file),false);
});
test('foreign listener is left running and the service is moved to a free port',async t=>{
 const server=http.createServer((q,r)=>{r.setHeader('content-type','application/json');r.end('{"success":true,"releaseId":"foreign"}');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(()=>new Promise(r=>server.close(r)));
 const foreignPort=server.address().port;
 const c=fixture(t,{PORT:String(foreignPort),JACO_ENABLE_CDP:'1'});
 const moves=await resolveServicePorts(c);
 const runtime=moves.find(m=>m.service==='runtime');
 assert.ok(runtime,'runtime is moved instead of blocking startup');
 assert.equal(runtime.from,foreignPort);assert.notEqual(runtime.to,foreignPort);
 assert.equal(c.env.JACO_RUNTIME_URL,'http://127.0.0.1:'+runtime.to);
 assert.equal(server.listening,true);
 assert.equal(readResolvedPorts(c.dataRoot).runtime.port,runtime.to);
});
test('PowerShell wrapper preserves BOM and preflight has no launch effects',{skip:process.platform!=='win32'},()=>{
 const file=path.resolve('agents/start-all.ps1');assert.equal(fs.readFileSync(file,'utf8').charCodeAt(0),0xFEFF);
 const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file,'-PreflightOnly'],{encoding:'utf8',windowsHide:true,timeout:20000});
 assert.equal(r.status,0,`Windows preflight stdout: ${r.stdout}\nWindows preflight stderr: ${r.stderr}`);assert.equal(JSON.parse(r.stdout).schema,'jaco.startup-preflight/v1');
});

test('Ollama discovery uses the host binary name and preserves explicit configuration', t => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-ollama-path-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const unix=path.join(dir,'ollama'), windows=path.join(dir,'ollama.exe'), custom=path.join(dir,'custom-model-server');
 for(const file of [unix,windows,custom])fs.writeFileSync(file,'fixture');
 assert.equal(ollamaExecutable({PATH:dir},'linux'),unix);
 assert.equal(ollamaExecutable({PATH:dir},'darwin'),unix);
 assert.equal(ollamaExecutable({PATH:dir},'win32'),windows);
 assert.equal(ollamaExecutable({PATH:dir,JACO_OLLAMA_EXECUTABLE:custom},'linux'),custom);
 assert.equal(ollamaExecutable({PATH:dir,JACO_OLLAMA_EXECUTABLE:path.join(dir,'missing')},'linux'),null);
 fs.unlinkSync(unix);
 assert.equal(ollamaExecutable({PATH:dir},'linux'),null);
});

test('runtime identity rejects a stale release despite matching package version', t => {
 const initial=fixture(t);
 const current='jaco-code-9.8.7';
 fs.writeFileSync(path.join(initial.runtime,'CURRENT_RELEASE.json'), JSON.stringify({ version: initial.version, releaseId: current }));
 const c=configuration(initial.root,{JACO_RUNTIME_DIR:initial.root});
 assert.equal(c.releaseId,current);
 const runtime=definitions(c).find(service=>service.id==='runtime');
 const response={success:true,product:'JACO Autonomus IDE',version:c.version};
 assert.equal(runtime.accept({...response,releaseId:current}),true);
 assert.equal(runtime.accept({...response,releaseId:'jaco-code-older'}),false);
 assert.equal(runtime.accept(response),false);
 fs.writeFileSync(path.join(initial.runtime,'CURRENT_RELEASE.json'), JSON.stringify({ version: 'older', releaseId: current }));
 assert.throws(()=>configuration(initial.root,{JACO_RUNTIME_DIR:initial.root}),/RUNTIME_RELEASE_VERSION_MISMATCH/);
});

test('a briefly locked startup receipt is retried, and other rename errors still fail',()=>{
 let calls=0;
 renameWithRetry('a','b',{waitMs:1,rename:()=>{if(++calls<3)throw Object.assign(new Error('locked'),{code:'EPERM'});}});
 assert.equal(calls,3);
 assert.throws(()=>renameWithRetry('a','b',{attempts:2,waitMs:1,rename:()=>{throw Object.assign(new Error('locked'),{code:'EPERM'});}}),/locked/);
 calls=0;
 assert.throws(()=>renameWithRetry('a','b',{waitMs:1,rename:()=>{calls++;throw Object.assign(new Error('gone'),{code:'ENOENT'});}}),/gone/);
 assert.equal(calls,1);
});

test('Aura owns the default Windows stack and never auto-selects Ollama despite old environment flags',t=>{
 const c=fixture(t,{
   JACO_MODEL_PROVIDER:'ollama',
   JACO_SEER_PROVIDER_PREFERENCE:'ollama',
   JACO_WORKPLACE_SUPERVISE_MODEL:'1',
 });
 assert.equal(c.env.JACO_AURA_UNIFIED_RUNTIME,'1');
 assert.equal(c.env.JACO_MODEL_PROVIDER,'aura');
 assert.equal(c.env.JACO_SEER_PROVIDER_PREFERENCE,'aura');
 assert.equal(c.env.JACO_WORKPLACE_SUPERVISE_MODEL,'0');
 const workplace=serviceEnvironment(c,'workplace');
 assert.equal(workplace.JACO_AURA_UNIFIED_RUNTIME,'1');
 assert.equal(workplace.JACO_SEER_PROVIDER_PREFERENCE,'aura');
 assert.equal(workplace.JACO_PLANNER_CHOICE_FILE,c.env.JACO_PLANNER_CHOICE_FILE);
 assert.throws(()=>fixture(t,{
   JACO_AURA_UNIFIED_RUNTIME:'0',
   JACO_MODEL_PROVIDER:'ollama',
   JACO_SEER_PROVIDER_PREFERENCE:'ollama',
 }),/AURA_LEGACY_MODEL_PROFILE_UNSUPPORTED/);
});

test('source-static uses TypeScript with the compiled UI and no dev Vite server', t=>{
 const c=fixture(t,{JACO_START_MODE:'source-static'});
 assert.equal(c.production,false);
 assert.equal(c.staticUi,true);
 assert.equal(serviceEnvironment(c,'runtime').NODE_ENV,'production');
 assert.deepEqual(definitions(c).find(s=>s.id==='runtime').args,['--import','tsx','server.ts']);
 fs.unlinkSync(path.join(c.runtime,'dist/server.cjs'));
 assert.equal(configuration(c.root,{JACO_START_MODE:'source-static'}).staticUi,true);
 fs.unlinkSync(path.join(c.runtime,'dist/index.html'));
 assert.throws(()=>configuration(c.root,{JACO_START_MODE:'source-static'}),/CLIENT_BUILD_REQUIRED/);
});

test('a child exiting cleanly without HTTP readiness fails immediately',async()=>{
 let calls=0;
 await assert.rejects(waitReady({id:'runtime'},'',180000,{
   child:{exitCode:0,signalCode:null},probeImpl:async()=>{calls++;return {state:'READY'};}
 }),/SERVICE_EXITED_BEFORE_READY:runtime:code=0/);
 assert.equal(calls,0);
});

test('a child exiting during a readiness probe cannot be reported ready',async()=>{
 const child={exitCode:null,signalCode:null};
 await assert.rejects(waitReady({id:'runtime'},'',180000,{
   child,probeImpl:async()=>{child.signalCode='SIGKILL';return {state:'READY'};}
 }),/SERVICE_EXITED_BEFORE_READY:runtime:code=null:signal=SIGKILL/);
});

test('static UI HTTP readiness requires a real nonempty JavaScript asset',async()=>{
 const base='http://127.0.0.1:3000';
 const html='<div id="root"></div><script type="module" src="/assets/index-test.js"></script>';
 const page=()=>new Response(html,{headers:{'content-type':'text/html'}});
 const ok=await inspectStaticUi(base,async url=>url.pathname==='/'?page():new Response('console.log("ok")',{headers:{'content-type':'text/javascript'}}));
 assert.equal(ok.state,'HTTP_READY');
 const missing=await inspectStaticUi(base,async()=>page());
 assert.equal(missing.state,'UNAVAILABLE','HTML fallback must not count as JavaScript');
 const empty=await inspectStaticUi(base,async url=>url.pathname==='/'?page():new Response('',{headers:{'content-type':'text/javascript'}}));
 assert.equal(empty.reason,'GUI_SCRIPT_EMPTY');
});

// 2026-11-25: Aura's Operator Stage is the start page; the IDE answers at /ide and is still what readiness proves.
test('static UI readiness finds the IDE at /ide behind the Operator Stage start page',async()=>{
 const base='http://127.0.0.1:3000';
 const ide='<div id="root"></div><script type="module" src="/assets/index-ide.js"></script>';
 const stage='<main id="stage"></main><script type="module" src="/stage.js"></script>';
 const seen=[];
 const r=await inspectStaticUi(base,async url=>{seen.push(url.pathname);
  if(url.pathname==='/ide')return new Response(ide,{headers:{'content-type':'text/html'}});
  if(url.pathname==='/')return new Response(stage,{headers:{'content-type':'text/html'}});
  return new Response('console.log("ide")',{headers:{'content-type':'text/javascript'}});});
 assert.equal(r.state,'HTTP_READY');
 assert.equal(r.entry,'/assets/index-ide.js');
 assert.equal(seen.includes('/'),false,'the stage page is not mistaken for the IDE');
});
