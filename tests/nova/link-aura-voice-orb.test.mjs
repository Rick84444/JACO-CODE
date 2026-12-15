import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const file = name => new URL('../../site/jacocode.com/public/link/'+name, import.meta.url);
const js=await fs.readFile(file('call.js'),'utf8');
globalThis.window={};
const { auraVoiceLevel, createCall } = await import('data:text/javascript,'+encodeURIComponent(js));

test('quiet stays dim, louder is stronger, and silence decays',()=>{
  const block=(n)=>new Float32Array(256).fill(n);
  assert.equal(auraVoiceLevel(block(0)),0);
  assert.ok(auraVoiceLevel(block(.14))>auraVoiceLevel(block(.04)));
  let level=0;
  for(let i=0;i<60;i++)level=auraVoiceLevel(block(1),level);
  assert.ok(level>.99&&level<=1);
  for(let i=0;i<60;i++)level=auraVoiceLevel(block(0),level);
  assert.ok(level<.001);
});

test('call uses Aura audio only and clears the meter on hangup', async()=>{
  let peer, tick, cancelled, closed=false, level=0, input, value;
  class Peer extends EventTarget {
    constructor(){super();peer=this;this.iceGatheringState='complete';}
    addTransceiver(){}
    createDataChannel(){return Object.assign(new EventTarget(),{close(){}});}
    async createOffer(){return {sdp:'offer'};}
    async setLocalDescription(x){this.localDescription=x;}
    async setRemoteDescription(){}
    close(){}
  }
  class Stream { tracks=[]; addTrack(t){this.tracks.push(t);} }
  class Context {
    async resume(){}
    async close(){closed=true;}
    createAnalyser(){return {getFloatTimeDomainData:s=>s.fill(value)};}
    createMediaStreamSource(stream){input=stream;return {connect(){},disconnect(){}};}
  }
  globalThis.document=new EventTarget();
  globalThis.RTCPeerConnection=Peer;
  globalThis.MediaStream=Stream;
  globalThis.requestAnimationFrame=fn=>{tick=fn;return 7;};
  globalThis.cancelAnimationFrame=id=>{cancelled=id;};
  window.AudioContext=Context;
  const audio=Object.assign(new EventTarget(),{play:async()=>{}});
  const orb={style:{setProperty:(name,x)=>{assert.equal(name,'--aura-voice-level');level=Number(x);}}};
  const call=createCall({send:async()=>({sdp:'answer',callId:'1'}),audio,orb,status(){},log(){},onEnd(){}});
  const track=kind=>peer.dispatchEvent(Object.assign(new Event('track'),{track:{kind}}));
  await call.start();
  track('video');
  assert.equal(input,undefined);
  assert.equal(audio.srcObject,undefined);
  track('audio');
  assert.deepEqual(input.tracks,[{kind:'audio'}]);
  assert.equal(audio.srcObject,input);
  value=.04;tick();const quiet=level;
  value=.14;tick();assert.ok(level>quiet);
  await call.hangUp();
  assert.equal(cancelled,7);
  assert.equal(level,0);
  assert.equal(audio.srcObject,null);
  assert.ok(closed);
});

test('link call has an orb, no avatar element, and a constant white glow',async()=>{
  const html=await fs.readFile(file('remote.html'),'utf8');
  const css=await fs.readFile(file('windows.css'),'utf8');
  assert.match(html,/id="auraVoiceOrb"/);
  assert.match(html,/<audio id="callAudio"/);
  assert.doesNotMatch(html,/id="(?:auraCover|portraitWait|callVideo)"/);
  assert.match(css,/box-shadow:0 0 18px 5px #ffffff49/);
});
