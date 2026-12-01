import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRelayLease} from './relay-lease.mjs';
test('overlapping deployment waits for current owner; no concurrent relay activation',async()=>{
  let held=false,released=0,activated=0,lost=0,scheduled;
  let c;
  const pool={async connect(){c=new EventEmitter();c.query=async()=>({rows:[{acquired:held===false}]});c.release=()=>released++;return c;}};
  held=true;
  const l=createRelayLease({pool,onAcquire:()=>activated++,onLost:()=>lost++,schedule:fn=>{scheduled=fn;return 1;},cancel:()=>{}});
  await l.start();assert.equal(l.active,false);assert.equal(released,1);assert.equal(activated,0);
  held=false;await l.start();assert.equal(l.active,true);assert.equal(activated,1);
  c.emit('error',new Error('lost'));assert.equal(l.active,false);assert.equal(lost,1);
});
test('stopping standby prevents late owner acquisition and destroys candidate',async()=>{
  let resolveQuery,destroyed=0,activated=0;
  const c=new EventEmitter();c.query=()=>new Promise(r=>resolveQuery=r);c.release=destroy=>{if(destroy)destroyed++;};
  const l=createRelayLease({pool:{connect:async()=>c},onAcquire:()=>activated++,onLost:()=>{},schedule:()=>{throw Error('unexpected retry');}});
  const start=l.start();await Promise.resolve();l.stop();resolveQuery({rows:[{acquired:true}]});await start;
  assert.equal(activated,0);assert.equal(destroyed,1);assert.equal(l.active,false);
});
