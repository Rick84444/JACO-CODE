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
test('uncorrelated response cannot attest mutation; queued work is not dispatched',async()=>{
  let calls=0,starts=0;
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',spawnImpl:()=>{starts++;return worker((r,c)=>{calls++;if(calls===1)c.stdout.write('{"ok":true,"verified":true}\n');else answer(c,r);});}});
  try{
    const [a,b]=await Promise.all([bridge.send({op:'mouse_click'}),bridge.send({op:'get_cursor'})]);
    assert.equal(a.outcomeUnknown,true);assert.equal(a.verified,false);
    assert.equal(b.error,'BRIDGE_NOT_DISPATCHED');assert.equal(b.outcomeUnknown,false);assert.equal(calls,1);
    // A send arriving after the failure uses a fresh worker once the old exit is confirmed.
    assert.ok((await bridge.send({op:'get_cursor'})).ok);
    assert.equal(starts,2);assert.equal(calls,2);
  }finally{bridge.close();}
});
test('timeout does not replay input; next send after confirmed exit uses a fresh worker',async()=>{
  const ops=[];let starts=0;
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',spawnImpl:()=>{starts++;return worker((r,c)=>{ops.push(r.op);if(ops.length>1)answer(c,r);});}});
  try{
    const a=await bridge.send({op:'key_press'},100);
    assert.equal(a.error,'BRIDGE_TIMEOUT');assert.equal(a.outcomeUnknown,true);
    const b=await bridge.send({op:'get_cursor'});
    assert.ok(b.ok);assert.equal(starts,2);
    assert.deepEqual(ops,['key_press','get_cursor']);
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
  assert.equal(ends,1);
  // A send in the retire gap queues behind the exit and dispatches on the fresh
  // worker instead of being refused; it never runs beside the retiring worker.
  const queued=bridge.send({op:'mouse_click'});
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(starts,1);
  proc.emit('exit',0);
  assert.ok((await queued).ok);
  assert.equal(starts,2);bridge.close();
});

test('send queued behind a retiring worker past its deadline is not dispatched late',async()=>{
  let starts=0,proc;
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',idleMs:10,retireTimeoutMs:5000,spawnImpl:()=>{
    starts++;proc=worker((r,c)=>answer(c,r));return proc;
  }});
  try{
    assert.ok((await bridge.send({op:'get_cursor'})).ok);
    await new Promise(resolve=>setTimeout(resolve,40));
    const late=await bridge.send({op:'mouse_click'},100);
    assert.equal(late.error,'BRIDGE_NOT_DISPATCHED');assert.equal(late.outcomeUnknown,false);
    assert.equal(starts,1);
    proc.emit('exit',0);
    assert.ok((await bridge.send({op:'get_cursor'})).ok);
    assert.equal(starts,2);
  }finally{bridge.close();}
});

test('retiring worker that ignores EOF is killed and queued send lands on a fresh worker',async()=>{
  let starts=0,kills=0;
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',idleMs:10,retireTimeoutMs:30,spawnImpl:()=>{
    starts++;
    const proc=worker((r,c)=>answer(c,r));
    const kill=proc.kill;proc.kill=()=>{kills++;return kill();};
    return proc;
  }});
  try{
    assert.ok((await bridge.send({op:'get_cursor'})).ok);
    await new Promise(resolve=>setTimeout(resolve,40));
    assert.ok((await bridge.send({op:'get_cursor'})).ok);
    assert.equal(kills,1);assert.equal(starts,2);
  }finally{bridge.close();}
});

test('worker whose kill produces no exit fails closed and admits no replacement',async()=>{
  let starts=0;
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',retireTimeoutMs:50,spawnImpl:()=>{
    starts++;
    const proc=worker(()=>{});
    proc.kill=()=>true;
    return proc;
  }});
  try{
    const a=await bridge.send({op:'key_press'},100);
    assert.equal(a.error,'BRIDGE_TIMEOUT');assert.equal(a.outcomeUnknown,true);
    const b=await bridge.send({op:'get_cursor'},2000);
    assert.equal(b.error,'BRIDGE_NOT_DISPATCHED');assert.equal(b.outcomeUnknown,false);
    assert.equal((await bridge.send({op:'get_cursor'})).error,'BRIDGE_UNAVAILABLE');
    assert.equal(starts,1);
  }finally{bridge.close();}
});

test('close during retiring refuses queued work and stays closed',async()=>{
  let starts=0;
  const bridge=createInputBridgeDaemon('fixture',{platform:'win32',idleMs:10,retireTimeoutMs:5000,spawnImpl:()=>{
    starts++;return worker((r,c)=>answer(c,r));
  }});
  assert.ok((await bridge.send({op:'get_cursor'})).ok);
  await new Promise(resolve=>setTimeout(resolve,40));
  const queued=bridge.send({op:'mouse_click'});
  bridge.close();
  const result=await queued;
  assert.equal(result.error,'BRIDGE_NOT_DISPATCHED');assert.equal(result.outcomeUnknown,false);
  assert.equal((await bridge.send({op:'get_cursor'})).error,'BRIDGE_UNAVAILABLE');
  assert.equal(starts,1);
});
