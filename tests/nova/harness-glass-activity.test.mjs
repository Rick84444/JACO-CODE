import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {glassExcerpt,createHarnessGlassPublisher,readHarnessGlass,startHarnessGlassWatcher} from '../../agents/lib/harness-glass-activity.mjs';
import {createComputerStage} from '../../agents/lib/computer-stage.mjs';
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'harness-glass-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return path.join(dir,'status.json');}
test('real workspace action displays only start and factual finish, without granting input or leaking data',async t=>{
  const file=fixture(t), now=()=>1000;
  let release,beat;
  const publisher=createHarnessGlassPublisher({file,now,every:f=>{beat=f;return {};},cancel:()=>{}});
  const result={verified:true,output:'private content',actionId:'private-id'};
  const promise=publisher.during('exec',()=>new Promise(r=>{release=r;}));
  const started=readHarnessGlass(file,now());
  assert.equal(started.tool,'exec');assert.equal(started.state,'RUNNING');assert.equal(started.active,1);
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/private|output|code|grant/);
  beat();release(result);assert.equal(await promise,result);
  const done=readHarnessGlass(file,now());
  assert.equal(done.id,started.id);assert.equal(done.state,'VERIFIED');assert.equal(done.active,0);
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/private|output|grant/);
  await assert.rejects(publisher.during('write',()=>{throw Error('private-error');}),/private-error/);
  assert.equal(readHarnessGlass(file,now()).state,'FAILED');
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/private/);
  await publisher.during('screen-act',()=>({status:'NEEDS_APPROVAL'}));
  assert.equal(readHarnessGlass(file,now()).state,'WAITING');
  await publisher.during('screen-act',()=>({status:'MANDATE_REQUIRED'}));
  assert.equal(readHarnessGlass(file,now()).state,'REFUSED');
});
test('concurrent work keeps its own identity, and corrupt, stale or oversized metadata is rejected',async t=>{
  const file=fixture(t); let time=1000,releaseA,releaseB,beat;
  const publisher=createHarnessGlassPublisher({file,now:()=>time,every:f=>{beat=f;return {};},cancel:()=>{}});
  const a=publisher.during('read',()=>new Promise(r=>releaseA=r));
  const first=readHarnessGlass(file,time);
  const b=publisher.during('write',()=>new Promise(r=>releaseB=r));
  assert.equal(readHarnessGlass(file,time).active,2);
  releaseB({verified:true});await b;
  assert.equal(readHarnessGlass(file,time).active,1);
  beat();assert.equal(readHarnessGlass(file,time).id,first.id);
  releaseA({status:'UNKNOWN'});await a;
  assert.equal(readHarnessGlass(file,time).state,'UNKNOWN');
  assert.equal(readHarnessGlass(file,time+7000),null);
  fs.writeFileSync(file,'x'.repeat(4097));assert.equal(readHarnessGlass(file,time),null);
  fs.writeFileSync(file,JSON.stringify({schema:1,id:first.id,state:'RUNNING',tool:'fake-keypress',active:1,at:time}));assert.equal(readHarnessGlass(file,time),null);
});
test('display-only watcher and existing glass stage show truthful Harness activity and never light invented keys',async t=>{
  const file=fixture(t),rows=[],calls=[];let time=1000,release,tick,beat;
  const stage=createComputerStage({enabled:true,language:()=> 'en',spawnImpl:()=>{
    const child=new EventEmitter();child.stdout=new EventEmitter();child.stdin=new EventEmitter();
    child.stdin.writableLength=0;child.stdin.write=value=>rows.push(JSON.parse(value));calls.push(child);return child;
  }});
  const publisher=createHarnessGlassPublisher({file,now:()=>time,every:f=>{beat=f;return {};},cancel:()=>{}});
  const stop=startHarnessGlassWatcher({file,now:()=>time,show:stage.harnessActivity,every:f=>{tick=f;return {};},cancel:()=>{}});
  const p=publisher.during('read',()=>new Promise(r=>release=r));
  tick();assert.equal(calls.length,1);assert.ok(rows.some(x=>x.t==='say'&&x.s.includes('reading file')));
  assert.ok(!rows.some(x=>['keys','char','click','aim'].includes(x.t)));
  assert.ok(!rows.some(x=>x.t==='replay'));
  assert.deepEqual(rows.filter(x=>x.t==='work').at(-1),{t:'work',v:[1]});
  time+=3000;beat();tick();assert.ok(rows.filter(x=>x.t==='warm').length>=2);
  release({verified:true});await p;tick();
  assert.ok(rows.some(x=>x.t==='say'&&x.s.includes('verified')));
  assert.deepEqual(rows.filter(x=>x.t==='work').at(-1),{t:'work',v:[0]});
  assert.equal(calls.length,1);
  stop();
});
test('text that was written is played back only after success, and is cleared from disk',async t=>{
  const file=fixture(t),timers=[];let time=1000;
  const publisher=createHarnessGlassPublisher({file,now:()=>time,every:()=>({}),cancel:()=>{},later:f=>{timers.push(f);return {};}});
  await publisher.during('write',()=>({verified:true}),{path:'notes/a.md',text:'Hello glass'});
  assert.equal(readHarnessGlass(file,time).text,'Hello glass');
  timers.shift()();
  assert.equal(readHarnessGlass(file,time).text,undefined);
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/Hello glass/);
  await publisher.during('edit',()=>({status:'NEEDS_APPROVAL'}),{path:'a.md',text:'not yet written'});
  assert.equal(readHarnessGlass(file,time).text,undefined);
});
test('secret files and secret-looking text are never played back',()=>{
  for(const [file,text] of [['.env','PORT=1'],['keys/server.pem','abc'],['a.js','const password = "x1"'],['a.md','ghp_'+'a1B2'.repeat(9)],['a.md','Zq8vT2nLx7Rk4Wm9Pd3Hs6Yb1Cf5'],['a.md','postgres://me:pw@host/db']])
    assert.equal(glassExcerpt(file,text),'',file+' '+text);
  assert.equal(glassExcerpt('src/a.js','const answer = 42;\r\n'),'const answer = 42;\n');
  assert.equal(glassExcerpt('a.md','x'.repeat(500)).length,120);
});
