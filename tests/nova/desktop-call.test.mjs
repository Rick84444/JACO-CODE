import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
for(const supported of [true,false])test('Aura desktop call, recognition '+supported,async()=>{
  const el={},events=[];
  const $=id=>el[id]??={dataset:{},setState(state){this.state=state},addEventListener(k,f){this[k+'Fn']=f},showModal(){this.open=true},close(){this.open=false}};
  const home={prepend(c){c.parentNode=home}};
  $('auraButton').parentNode=home;
  $('callViewport').append=c=>{c.parentNode=$('callViewport')};
  let compact=true;
  const ctx={$,desktopText:(en)=>en,aura:{isCompact:()=>compact,setCompact:v=>compact=v},Event,dispatchEvent(){},detached:false,Recognition:supported,talking:false,voice:{on:false,stop(){events.push('stop')}},
    setTalking(v){events.push(v);ctx.talking=v},MutationObserver:class{observe(){}},setTimeout(){},clearTimeout(){}};
  vm.runInNewContext(source.slice(source.indexOf('function installAuraCall()'),source.indexOf('function applyDesktopWindowCommand')),ctx);
  assert.deepEqual(events,[]);
  await $('callAura')['aura-pressFn']();
  assert.equal(ctx.voice.on,supported);
  assert.equal($('hangUp').textContent,supported?'Hang up':'Close');
  assert.equal($('auraButton').parentNode,$('callViewport'));assert.equal($('auraButton').state,supported?'listening':'error');
  assert.equal(compact,false);
  $('hangUp').clickFn();
  assert.deepEqual(events,supported?[true,false,'stop']:[]);
  assert.equal(ctx.voice.on,false);
  assert.equal(compact,true);
  assert.equal($('auraButton').parentNode,home);assert.equal($('auraButton').state,'idle');
  await $('callAura')['aura-pressFn']();
  $('auraCall').cancelFn({preventDefault(){}});
  assert.equal(ctx.talking,false);
  assert.equal($('auraCall').open,false);
});
test('call uses the glass Aura button, avatar off, no portrait fallback',()=>{
  const html=fs.readFileSync(new URL('../../runtime/operator-stage/index.html',import.meta.url),'utf8');
  assert.match(html,/id="callViewport"/);
  assert.match(html,/<jaco-aura-button id="auraButton" size="large"/);assert.match(html,/<jaco-aura-button id="callAura" size="small"/);assert.doesNotMatch(html,/id="orb"|auraStill|<dialog id="auraCall"[^]*?<img[^]*?<\/dialog>/);
});
