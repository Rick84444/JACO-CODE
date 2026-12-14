import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { bounds, desktop } from '../../site/jacocode.com/public/link/windows.mjs';
import { queryFor } from '../../site/jacocode.com/public/link/local-tools.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';
import { withHeaders } from '../../site/jacocode.com/worker.mjs';
const link = new URL('../../site/jacocode.com/public/link/',import.meta.url);
const read = file => readFileSync(new URL(file,link),'utf8');

test('only the approved portrait is bundled for calls and every new module is in the shell',()=>{
  const html=read('remote.html'),sw=read('sw.js');
  const cover='aura-96d5e9ec.webp';
  assert.equal(createHash('sha256').update(readFileSync(new URL(cover,link))).digest('hex'),'96d5e9ec7c3c6c57b759677e95cf2bd5dc2f1726334e1f9446bc209bf7510b4e');
  assert.ok(html.includes(cover));
  assert.doesNotMatch(html+sw,/aura-orb|orb-video/);
  for(const name of [cover,'desktop-taskbar.mjs','windows.css','windows.mjs','local-tools.mjs','hub.css'])assert.ok(sw.includes('/link/'+name));
  for(const path of ['/link/remote','/link/remote.html'])assert.match(withHeaders(new Response(''),path).headers.get('permissions-policy'),/microphone=\(self\)/);
  assert.match(withHeaders(new Response(''),'/link/other').headers.get('permissions-policy'),/microphone=\(\)/);
});
test('tool consoles only use existing read routes',()=>{
  for(const cmd of ['ls','read src/app.js','find hello world','tools','tools jobbi','health','version','status action-1234567890-deadbeef']){
    const [method,path]=queryFor(cmd);
    assert.ok(permittedRemoteCall(method,path));assert.doesNotMatch(path,/change|write|edit|run$|start-goal/);
  }
  for(const cmd of ['run pwd','delete file','find','status bad'])assert.throws(()=>queryFor(cmd));
});
test('desktop windows fit the display and two independent consoles minimize, restore and close',t=>{
  assert.deepEqual(bounds(360,300,900,-8,500,270),{left:0,top:0,width:360,height:270});
  class Node {
    children=[];style={};dataset={};classList={add(){},toggle(){},remove(){}};clientWidth=1200;clientHeight=700;
    append(...items){this.children.push(...items);}
    addEventListener(name,fn){this[name]=fn;}
    setAttribute(){} remove(){this.removed=true;}
  }
  const ids=new Map();
  const doc={createElement:()=>new Node(),getElementById(id){if(!ids.has(id))ids.set(id,new Node());return ids.get(id);}};
  const globals={document:doc,matchMedia:()=>({matches:false}),addEventListener(){}};
  for(const [key,value] of Object.entries(globals)){const old=globalThis[key];globalThis[key]=value;t.after(()=>{if(old===undefined)delete globalThis[key];else globalThis[key]=old;});}
  let closed=0;
  const d=desktop({activate(){},createConsole:()=>()=>closed++});
  d.open('terminal');d.open('terminal');
  const [first,second]=ids.get('surface').children;
  ids.get('tile').onclick();assert.notEqual(first.style.left,second.style.left);
  const task=ids.get('running').children[1];task.click();assert.equal(second.hidden,true);
  task.click();assert.equal(second.hidden,false);
  second.children[0].children.at(-1).click();assert.ok(second.removed);assert.equal(closed,1);
  d.reset();assert.equal(closed,2);
});
test('call keeps audio and video together and never substitutes an older face', async()=>{
  const code=read('call.js');
  const events={},messages={};
  class Peer{
    iceGatheringState='complete';localDescription={sdp:'sdp'};
    addTransceiver(){} createDataChannel(){return {addEventListener:(k,fn)=>{messages[k]=fn;},close(){}};}
    addEventListener(k,fn){events[k]=fn;} createOffer(){} setRemoteDescription(){} setLocalDescription(){} close(){}
  }
  class Stream{ tracks=[];addTrack(t){this.tracks.push(t);}getVideoTracks(){return this.tracks.filter(t=>t.kind==='video');} }
  const factory=Function('window','document','RTCPeerConnection','MediaStream',code.replaceAll('export function','function')+';return createCall;')({},{addEventListener(){}},Peer,Stream);
  const cover={},video={classList:{toggle(){},remove(){}},play:async()=>{}};
  const call=factory({video,cover,portrait:{},send:async()=>({sdp:'sdp',callId:'demo'}),status(){},onEnd(){}});
  await call.start();
  for(const kind of ['video','audio'])events.track({track:{kind,addEventListener(){}}});
  assert.equal(video.srcObject.tracks.length,2);
  const version=v=>messages.message({data:JSON.stringify({type:'portrait',version:v})});
  version('333E2-G');assert.equal(cover.hidden,false);
  version('333E2');assert.equal(cover.hidden,true);
  await call.hangUp();assert.equal(cover.hidden,false);assert.equal(video.srcObject,null);
});
