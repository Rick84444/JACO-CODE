import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough,Writable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {createInputBridgeDaemon} from '../../agents/lib/input-bridge-daemon.mjs';
function worker(handler){
  const c=new EventEmitter();
  c.stdout=new PassThrough();c.stderr=new PassThrough();
  c.kill=()=>{c.emit('exit');return true;};
  c.stdin=new Writable({write(chunk,_encoding,done){handler(JSON.parse(chunk.toString()),c);done();}});
  return c;
}
const answer=(c,request,extra={})=>c.stdout.write(JSON.stringify({reqId:request.reqId,ok:true,verified:true,...extra})+'\n');
test('persistent bridge uses one process and serializes correlated requests',async()=>{
  let starts=0;const requests=[];
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',spawnImpl:()=>{starts++;return worker((r,c)=>{requests.push(r);answer(c,r);});}});
  try{
    const results=await Promise.all([bridge.send({op:'get_cursor'}),bridge.send({op:'get_cursor'})]);
    assert.equal(starts,1);assert.equal(requests.length,2);assert.notEqual(requests[0].reqId,requests[1].reqId);
    assert.ok(requests.every(r=>r.DeadlineMs>Date.now()));assert.ok(results.every(r=>r.ok&&r.verified));
  }finally{bridge.close();}
});
test('uncorrelated response cannot attest mutation; queued work waits for confirmed exit, mutation never replayed',async()=>{
  let starts=0;const ops=[];
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',spawnImpl:()=>{starts++;return worker((r,c)=>{ops.push(r.op);c.stdout.write('{"ok":true,"verified":true}\n');});}});
  try{
    const [a,b]=await Promise.all([bridge.send({op:'mouse_click'}),bridge.send({op:'get_cursor'})]);
    assert.equal(a.outcomeUnknown,true);assert.equal(a.verified,false);
    // b was never dispatched to the invalidated worker; it ran once, on the
    // fresh worker started after the old one's confirmed exit (kill emits it).
    assert.equal(b.outcomeUnknown,false);assert.equal(b.ok,false);
    assert.deepEqual(ops,['mouse_click','get_cursor']);assert.equal(starts,2);
  }finally{bridge.close();}
});
test('timeout does not replay input; next send runs once on a fresh worker after confirmed exit',async()=>{
  let starts=0;const ops=[];
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',spawnImpl:()=>{starts++;const n=starts;return worker((r,c)=>{ops.push(r.op);if(n>1)answer(c,r);});}});
  try{
    const a=await bridge.send({op:'key_press'},100);
    assert.equal(a.error,'BRIDGE_TIMEOUT');assert.equal(a.outcomeUnknown,true);
    const b=await bridge.send({op:'get_cursor'});
    assert.equal(b.ok,true);assert.equal(starts,2);
    assert.deepEqual(ops,['key_press','get_cursor'],'timed-out mutation dispatched exactly once');
  }finally{bridge.close();}
});
test('actual Windows daemon compiles and executes consecutive non-input fixtures',{skip:process.platform!=='win32'},async()=>{
  const script=fileURLToPath(new URL('../../agents/input-bridge.ps1',import.meta.url));
  const bridge=createInputBridgeDaemon(script);
  try{
    for(let i=0;i<2;i++){
      const result=await bridge.send({op:'self_test'},30000);
      assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.checks,3);assert.equal(result.inputDispatched,false);
    }
  }finally{bridge.close();}
});

test('read-only interactive session probe reuses the original single Win32 worker',async()=>{
  let starts=0,mutations=0;
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',spawnImpl:()=>{
    starts++;
    return worker((request,child)=>{
      if(request.op!=='session_status')mutations++;
      answer(child,request,{schema:'jaco.desktop-session/v1',interactive:true,sessionId:2,foregroundHwnd:410,inputDesktop:'Default'});
    });
  }});
  try {
    const result=await bridge.send({op:'session_status'});
    assert.equal(result.ok,true);
    assert.equal(result.sessionId,2);
    assert.equal(mutations,0);
    assert.equal(starts,1);
  } finally {bridge.close();}
});

test('idle worker drains, exits on EOF and restarts only after exit',async()=>{
  let starts=0,proc,ends=0;
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',idleMs:10,spawnImpl:()=>{
    starts++;
    proc=worker((r,c)=>setTimeout(()=>answer(c,r),25));
    proc.stdin.on('finish',()=>ends++);
    return proc;
  }});
  const requests=await Promise.all([bridge.send({op:'get_cursor'}),bridge.send({op:'get_cursor'})]);
  assert.ok(requests.every(x=>x.ok));assert.equal(ends,0);
  await new Promise(resolve=>setTimeout(resolve,60));
  assert.equal(ends,1,'one idle timer, one EOF');
  // A send during retiring queues instead of refusing, and dispatches only
  // after the retiring worker's confirmed exit, on a fresh worker.
  const queuedSend=bridge.send({op:'mouse_click'});
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(starts,1,'no second worker while retiring');
  proc.emit('exit',0);
  assert.ok((await queuedSend).ok);
  assert.equal(starts,2);bridge.close();
});

test('send queued during retiring past its deadline is never dispatched late',async()=>{
  let starts=0,proc;const ops=[];
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',idleMs:10,retireTimeoutMs:10000,spawnImpl:()=>{
    starts++;proc=worker((r,c)=>{ops.push(r.op);answer(c,r);});return proc;
  }});
  try{
    assert.ok((await bridge.send({op:'get_cursor'})).ok);
    await new Promise(resolve=>setTimeout(resolve,40)); // retiring, EOF sent, no exit yet
    const late=await bridge.send({op:'mouse_click'},100);
    assert.equal(late.error,'BRIDGE_NOT_DISPATCHED');assert.equal(late.outcomeUnknown,false);
    proc.emit('exit',0);
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.deepEqual(ops,['get_cursor'],'deadline-passed send was not dispatched after exit');
    assert.ok((await bridge.send({op:'get_cursor'})).ok);
    assert.equal(starts,2);
  }finally{bridge.close();}
});

test('retire hang: EOF without exit escalates to kill, then fresh worker',async()=>{
  let starts=0,kills=0;
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',idleMs:10,retireTimeoutMs:30,killTimeoutMs:1000,spawnImpl:()=>{
    starts++;const proc=worker((r,c)=>answer(c,r));
    proc.kill=()=>{kills++;proc.emit('exit');return true;};
    return proc;
  }});
  try{
    assert.ok((await bridge.send({op:'get_cursor'})).ok);
    await new Promise(resolve=>setTimeout(resolve,90)); // idle -> EOF -> retire timeout -> kill -> exit
    assert.equal(kills,1);
    assert.ok((await bridge.send({op:'get_cursor'})).ok);
    assert.equal(starts,2);
  }finally{bridge.close();}
});

test('exit unconfirmed after kill fails closed; late confirmed exit reopens',async()=>{
  let starts=0,proc;
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',idleMs:10,retireTimeoutMs:20,killTimeoutMs:30,spawnImpl:()=>{
    starts++;proc=worker((r,c)=>answer(c,r));
    proc.kill=()=>true; // never exits on kill
    return proc;
  }});
  try{
    assert.ok((await bridge.send({op:'get_cursor'})).ok);
    await new Promise(resolve=>setTimeout(resolve,40)); // retiring, kill sent, exit unconfirmed
    const refused=await bridge.send({op:'mouse_click'},5000);
    assert.equal(refused.error,'BRIDGE_WORKER_EXIT_UNCONFIRMED');
    assert.equal(refused.outcomeUnknown,false);
    assert.equal(starts,1,'never two workers');
    proc.emit('exit',0);
    assert.ok((await bridge.send({op:'get_cursor'})).ok);
    assert.equal(starts,2);
  }finally{bridge.close();}
});

test('close during retiring is permanent and queued send never dispatches',async()=>{
  let starts=0,proc;const ops=[];
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',idleMs:10,retireTimeoutMs:10000,spawnImpl:()=>{
    starts++;proc=worker((r,c)=>{ops.push(r.op);answer(c,r);});return proc;
  }});
  assert.ok((await bridge.send({op:'get_cursor'})).ok);
  await new Promise(resolve=>setTimeout(resolve,40)); // retiring
  const queuedSend=bridge.send({op:'mouse_click'});
  bridge.close();
  proc.emit('exit',0);
  const result=await queuedSend;
  assert.equal(result.ok,false);assert.equal(result.outcomeUnknown,false);
  assert.deepEqual(ops,['get_cursor']);
  assert.equal((await bridge.send({op:'get_cursor'})).error,'BRIDGE_UNAVAILABLE');
  assert.equal(starts,1);
});
