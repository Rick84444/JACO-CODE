import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createProcessTools,MAX_PROCESSES} from '../../runtime/src/server/connected/processTools.mjs';
const system={Id:4,ProcessName:'System',WorkingSet64:0};
const proc=(birth='638000000000000000')=>({Id:101,ProcessName:'fixture',WorkingSet64:1024,Birth:birth});
function fixture(after){let killed=[],attempted=false;const tools=createProcessTools({platform:'win32',selfPid:999,parentPid:998,sleep:async()=>{},listRaw:async()=>attempted?after:JSON.stringify([system,proc()]),killImpl:(pid,signal)=>{killed.push([pid,signal]);attempted=true;}});return{tools,killed};}

test('malformed post-stop snapshot proves nothing and must not report terminated',async()=>{
 const {tools,killed}=fixture('not json');const r=await tools.kill({pid:101,expectedName:'fixture'});
 assert.equal(r.result,'unknown');assert.equal(r.verified,false);assert.equal(r.error,'PROCESS_STATE_UNKNOWN');assert.deepEqual(killed,[[101,'SIGTERM']]);
});
test('PID now reused by a process with the same name must not receive a second termination',async()=>{
 const {tools,killed}=fixture(JSON.stringify([system,proc('638000000000001000')]));const r=await tools.kill({pid:101,expectedName:'fixture'});
 assert.equal(r.result,'terminated');assert.equal(r.verified,true);assert.deepEqual(killed,[[101,'SIGTERM']]);
});
test('a still-running process is never force-killed as an automatic retry',async()=>{
 const {tools,killed}=fixture(JSON.stringify([system,proc()]));const r=await tools.kill({pid:101,expectedName:'fixture'});
 assert.equal(r.result,'still-running');assert.equal(r.verified,false);assert.deepEqual(killed,[[101,'SIGTERM']]);
});
test('a truncated post-stop observation cannot establish an absent PID',async()=>{
 const rows=[system,proc(),...Array.from({length:MAX_PROCESSES},(_,i)=>({Id:1000+i,ProcessName:'other',WorkingSet64:20*1024*1024}))];
 const {tools,killed}=fixture(JSON.stringify(rows));const r=await tools.kill({pid:101,expectedName:'fixture'});
 assert.equal(r.result,'unknown');assert.equal(r.verified,false);assert.deepEqual(killed,[[101,'SIGTERM']]);
});
test('mismatched present birth identity is refused before a signal even if name and pid match',async()=>{
 const {tools,killed}=fixture(JSON.stringify([system,proc()]));
 await assert.rejects(tools.kill({pid:101,expectedName:'fixture',expectedBirth:'638000000000001000'}),/PROCESS_CHANGED/);
 assert.deepEqual(killed,[]);
});

test('a stop without a fresh expected name is refused, not a bare-PID kill',async()=>{
 const {tools,killed}=fixture(JSON.stringify([system,proc()]));
 await assert.rejects(tools.kill({pid:101}),/PROCESS_IDENTITY_REQUIRED/);assert.deepEqual(killed,[]);
});

test('signal failure followed by disappearance is not attributed to this action',async()=>{
 let attempted=false;const tools=createProcessTools({platform:'win32',selfPid:999,parentPid:998,sleep:async()=>{},listRaw:async()=>JSON.stringify(attempted?[system]:[system,proc()]),killImpl:()=>{attempted=true;throw Error('EPERM');}});
 const result=await tools.kill({pid:101,expectedName:'fixture'});assert.equal(result.result,'unknown');assert.equal(result.verified,false);
});

test('a real local disposable child exits once, verified using the actual process list',async t=>{
 // The test runner itself can use the installed JACO Node executable. That
 // path must remain protected even for a disposable child, so copy Node to a
 // private temporary fixture on Windows instead of weakening the protection.
 const dir=process.platform==='win32'?await fs.mkdtemp(path.join(os.tmpdir(),'jaco-disposable-node-')):null;
 const exe=dir?path.join(dir,'fixture-node.exe'):process.execPath;
 if(dir)await fs.copyFile(process.execPath,exe);
 const child=spawn(exe,['-e','console.log("READY"); setInterval(()=>{},1000)'],{stdio:['ignore','pipe','ignore']});
 t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}if(dir)await fs.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 await once(child.stdout,'data');const exit=once(child,'exit');
 const tools=createProcessTools();const list=await tools.list({limit:MAX_PROCESSES,fresh:true});
 const item=list.processes.find(p=>p.pid===child.pid);assert.ok(item&&!item.protected);
 const result=await tools.kill({pid:child.pid,expectedName:item.name,...(item.birthId?{expectedBirth:item.birthId}:{})});await exit;
 assert.equal(result.verified,true);assert.equal(result.result,'terminated');
});

test('Windows Idle PID zero is protected, but does not make a complete snapshot incomplete',async()=>{
 const idle={Id:0,ProcessName:'Idle',WorkingSet64:0};
 let stopped=false;const tools=createProcessTools({platform:'win32',selfPid:999,parentPid:998,sleep:async()=>{},
 listRaw:async()=>JSON.stringify(stopped?[idle,system]:[idle,system,proc()]),killImpl:()=>{stopped=true;}});
 const snapshot=await tools.list({limit:MAX_PROCESSES,fresh:true});
 assert.equal(snapshot.complete,true);assert.equal(snapshot.processes.find(p=>p.pid===0).protected,true);
 await assert.rejects(tools.kill({pid:0,expectedName:'Idle'}),/PROCESS_PID_INVALID/);
 assert.equal((await tools.kill({pid:101,expectedName:'fixture'})).verified,true);
});
test('unreadable or forged zero PID row still makes Windows snapshot incomplete',async()=>{
 for(const bad of [{Id:null,ProcessName:'Idle'},{Id:0,ProcessName:'not-idle'},{Id:-1,ProcessName:'Idle'}]){
  const tools=createProcessTools({platform:'win32',listRaw:async()=>JSON.stringify([system,proc(),bad])});
  assert.equal((await tools.list({limit:MAX_PROCESSES,fresh:true})).complete,false);
 }
});

test('Windows native stop binds the private executable and birth without publishing its path',async()=>{
 const image='C:\\fixture\\private\\node.exe',birthUtc='2026-12-25T10:00:00.0000000Z';
 let called=0;
 const tools=createProcessTools({platform:'win32',selfPid:999,parentPid:998,
 listRaw:async()=>JSON.stringify([system,{...proc(),Image:image,BirthUtc:birthUtc}]),
 ownedStopImpl:async(record,expectedImage)=>{called++;assert.deepEqual(record,{pid:101,birth:birthUtc});assert.equal(expectedImage,image);return 'STOPPED';}});
 const list=await tools.list({limit:MAX_PROCESSES,fresh:true});
 assert.doesNotMatch(JSON.stringify(list),/private/);
 assert.equal((await tools.kill({pid:101,expectedName:'fixture',expectedBirth:proc().Birth})).verified,true);
 assert.equal(called,1);
});
test('native stop fails closed on unknown identity or JACO image even if name is node',async()=>{
 for(const item of [{...proc()},{...proc(),Image:'C:\\JACO CODE\\tools\\node\\node.exe',BirthUtc:'2026-12-25T10:00:00.0000000Z'}]){
  let called=0;const tools=createProcessTools({platform:'win32',selfPid:999,parentPid:998,listRaw:async()=>JSON.stringify([system,item]),ownedStopImpl:async()=>{called++;return 'STOPPED';}});
  await assert.rejects(tools.kill({pid:101,expectedName:'fixture'}),/PROCESS_OWNER_UNVERIFIED|PROCESS_PROTECTED_JACO/);
  assert.equal(called,0);
 }
});
