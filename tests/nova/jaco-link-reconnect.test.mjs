import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';

const did='abcdefghijklmnopqr';
const token='a'.repeat(90);
const rpc={type:'rpc',id:'request-123',method:'POST',path:'/api/aura/chat',body:{message:'fixture'}};
function fixture(t,fetchImpl=async()=>Response.json({ok:true})){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-link-reconnect-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'host.json');
  fs.writeFileSync(file,JSON.stringify({origin:'https://jacocode.com',deviceId:did,hostToken:token}));
  const sockets=[],timers=[];
  class Ws extends EventEmitter{
    readyState=1;
    sent=[];
    send(raw){this.sent.push(JSON.parse(raw));}
    close(code){this.readyState=3;this.emit('close',code);}
  }
  const opts={file,fetchImpl,schedule:fn=>{timers.push(fn);return timers.length;},cancel:()=>{},
    websocketFactory:()=>{const ws=new Ws();sockets.push(ws);return ws;}};
  const host=createJacoLinkHost(opts);
  t.after(()=>host.stop());
  host.resume();sockets[0].emit('open');
  return {host,opts,sockets,timers};
}
test('saved pairing reconnects on a fresh host without exposing the ticket',t=>{
  const {host,opts,sockets}=fixture(t);
  host.stop();
  const restarted=createJacoLinkHost(opts);
  t.after(()=>restarted.stop());
  restarted.resume();sockets[1].emit('open');
  assert.equal(restarted.status().state,'CONNECTED');
  assert.equal(restarted.status().deviceId,did);
  assert.equal(JSON.stringify(restarted.status()).includes(token),false);
  assert.throws(()=>createJacoLinkHost({...opts,origin:'https://cloud.jacocode.com'}),/LINK_PAIRING_ORIGIN_MISMATCH/);
});
test('revocation does not automatically reconnect',t=>{
  const {host,sockets,timers}=fixture(t);
  sockets[0].close(4003);
  assert.equal(host.status().state,'REVOKED');
  assert.equal(timers.length,0);
});
test('an ambiguous POST is not automatically replayed on reconnect',async t=>{
  let calls=0;
  const {host,sockets,timers}=fixture(t,async()=>{calls++;throw Error('fixture disconnect');});
  sockets[0].emit('message',Buffer.from(JSON.stringify(rpc)));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sockets[0].sent.at(-1).body.error,'LOCAL_RESULT_UNKNOWN');
  sockets[0].close(1006);timers.shift()();sockets[1].emit('open');
  assert.equal(host.status().state,'CONNECTED');
  assert.equal(calls,1);
});
test('a late response from an old socket never reaches the replacement', {todo:'Known race: handoff to host owners #492/#355; remove todo with fix'},async t=>{
  let release,calls=0;
  const {sockets,timers}=fixture(t,()=>{calls++;return new Promise(resolve=>{release=resolve;});});
  sockets[0].emit('message',Buffer.from(JSON.stringify(rpc)));
  sockets[0].close(1006);timers.shift()();sockets[1].emit('open');
  release(Response.json({ok:true}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,1);
  assert.equal(sockets[1].sent.length,0);
});
