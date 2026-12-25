import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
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
 const child=spawn(process.execPath,['-e','console.log("READY"); setInterval(()=>{},1000)'],{stdio:['ignore','pipe','ignore']});t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();});
 await once(child.stdout,'data');const exit=once(child,'exit');
 const tools=createProcessTools();const list=await tools.list({limit:MAX_PROCESSES,fresh:true});
 const item=list.processes.find(p=>p.pid===child.pid);assert.ok(item&&!item.protected);
 const result=await tools.kill({pid:child.pid,expectedName:item.name});await exit;
 assert.equal(result.verified,true);assert.equal(result.result,'terminated');
});
