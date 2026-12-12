import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {STAGE_FILES} from '../../runtime/scripts/build-operator-stage.mjs';
const source=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
for(const supported of [true,false])test('Aura desktop call, recognition '+supported,async()=>{
  const el={},events=[];
  const $=id=>el[id]??={dataset:{},addEventListener(k,f){this[k+'Fn']=f},showModal(){this.open=true},close(){this.open=false}};
  const ctx={$,detached:false,Recognition:supported,talking:false,voice:{on:false,stop(){events.push('stop')}},
    setTalking(v){events.push(v);ctx.talking=v},MutationObserver:class{observe(){}},setTimeout(){},clearTimeout(){}};
  vm.runInNewContext(source.slice(source.indexOf('function installAuraCall()'),source.indexOf('function applyDesktopWindowCommand')),ctx);
  assert.deepEqual(events,[]);
  await $('callAura').clickFn();
  assert.equal(ctx.voice.on,supported);
  $('hangUp').clickFn();
  assert.deepEqual(events,supported?[true,false,'stop']:[]);
  assert.equal(ctx.voice.on,false);
  await $('callAura').clickFn();
  $('auraCall').cancelFn({preventDefault(){}});
  assert.equal(ctx.talking,false);
  assert.equal($('auraCall').open,false);
});
test('Aura call assets ship with desktop',()=>{
  for(const name of ['vendor/aura334.webp','vendor/blink334.webp']){
    const data=fs.readFileSync(new URL('../../runtime/'+STAGE_FILES[name],import.meta.url));
    assert.equal(data.toString('ascii',8,12),'WEBP');
  }
});
