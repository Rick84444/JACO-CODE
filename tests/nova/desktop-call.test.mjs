import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
for(const supported of [true,false])test('Aura desktop call, recognition '+supported,async()=>{
  const el={},events=[];
  const $=id=>el[id]??={dataset:{},addEventListener(k,f){this[k+'Fn']=f},showModal(){this.open=true},close(){this.open=false}};
  const home={prepend(c){c.parentNode=home}};
  $('orb').parentNode=home;
  $('callViewport').append=c=>{c.parentNode=$('callViewport')};
  let compact=true;
  const ctx={$,aura:{isCompact:()=>compact,setCompact:v=>compact=v},Event,dispatchEvent(){},detached:false,Recognition:supported,talking:false,voice:{on:false,stop(){events.push('stop')}},
    setTalking(v){events.push(v);ctx.talking=v},MutationObserver:class{observe(){}},setTimeout(){},clearTimeout(){}};
  vm.runInNewContext(source.slice(source.indexOf('function installAuraCall()'),source.indexOf('function applyDesktopWindowCommand')),ctx);
  assert.deepEqual(events,[]);
  await $('callAura').clickFn();
  assert.equal(ctx.voice.on,supported);
  assert.equal($('orb').parentNode,$('callViewport'));
  assert.equal(compact,false);
  $('hangUp').clickFn();
  assert.deepEqual(events,supported?[true,false,'stop']:[]);
  assert.equal(ctx.voice.on,false);
  assert.equal(compact,true);
  assert.equal($('orb').parentNode,home);
  await $('callAura').clickFn();
  $('auraCall').cancelFn({preventDefault(){}});
  assert.equal(ctx.talking,false);
  assert.equal($('auraCall').open,false);
});
test('call uses live canvas without a portrait overlay',()=>{
  const html=fs.readFileSync(new URL('../../runtime/operator-stage/index.html',import.meta.url),'utf8');
  assert.match(html,/id="callViewport"/);
  assert.doesNotMatch(html,/<dialog id="auraCall"[^]*?<img[^]*?<\/dialog>/);
});
