import test from 'node:test';
import assert from 'node:assert/strict';
import {createPerformancePlan,rememberPerformancePlan,takePerformancePlan,createCueGate} from './auraPerformance.mjs';
test('only a live stage directive on its own line can request the code view', () => {
  const message = '[[jaco:open code]]\nJag börjar med koden.';
  assert.deepEqual(createPerformancePlan(message).parts[0].cues, [{type:'open', value:'code'}]);
  assert.deepEqual(createPerformancePlan(message, {allowStage:false}).parts[0].cues, []);
  assert.deepEqual(createPerformancePlan(message, {enabled:false}).parts[0].cues, []);
  for (const part of createPerformancePlan('\x60\x60\x60\n' + message + '\n\x60\x60\x60').parts) {
    assert.deepEqual(part.cues, []);
  }
});
test('directives attach to the next spoken segment, not the first audio part',()=>{
  const p=createPerformancePlan('Hej.\n[[jaco:focus browser]]\n[[jaco:expression warm]]\nHär är sidan.\n[[jaco:motion explain]]\nSå fungerar det.');
  assert.equal(p.parts[0].text,'Hej.');assert.deepEqual(p.parts[0].cues,[]);
  assert.deepEqual(p.parts[1].cues,[{type:'focus',value:'browser'},{type:'expression',value:'warm'}]);
  assert.deepEqual(p.parts[2].cues,[{type:'motion',value:'explain'}]);
  assert.doesNotMatch(p.text,/jaco:/);
});
test('code blocks, inline instructions, invalid values and trailing cues never execute',()=>{
  const p=createPerformancePlan('Exempel:\n```\n[[jaco:motion advance]]\n```\nInline [[jaco:motion return]].\n[[jaco:expression angry]]\nHej.\n[[jaco:motion advance]]');
  assert.ok(p.parts.every(p=>!p.cues.length));assert.ok(p.parts.every(p=>!p.text.includes('jaco:')));
});
test('closed budget, degraded output and IDE panel restriction',()=>{
  const raw='[[jaco:focus browser]]\n[[jaco:motion explain]]\n[[jaco:motion advance]]\n[[jaco:expression warm]]\n[[jaco:expression concerned]]\nHej.';
  assert.equal(createPerformancePlan(raw).parts[0].cues.length,3);
  assert.ok(createPerformancePlan(raw,{enabled:false}).parts.every(p=>!p.cues.length));
  assert.ok(createPerformancePlan(raw,{allowStage:false}).parts.every(p=>p.cues.every(c=>c.type!=='focus')));
});
test('transient IDE plans are exact-match and consume-once; history never replays cues',()=>{
  rememberPerformancePlan('reply','[[jaco:expression warm]]\nHej.');
  assert.equal(takePerformancePlan('reply','Hej.').parts[0].cues.length,1);
  assert.equal(takePerformancePlan('reply','Hej.').parts[0].cues.length,0);
  rememberPerformancePlan('other','[[jaco:motion advance]]\nHej.');
  assert.equal(takePerformancePlan('other','different').parts[0].cues.length,0);
});
test('cue gate rejects duplicate playback and stale generations',()=>{
  const seen=[],g=createCueGate(c=>seen.push(c)),a=g.begin();
  assert.equal(g.play(a,0,['first']),true);assert.equal(g.play(a,0,['duplicate']),false);
  g.cancel();assert.equal(g.play(a,1,['late']),false);
  const b=g.begin();assert.equal(g.play(b,0,['new']),true);assert.deepEqual(seen,['first','new']);
});

test('one compact body-language cue composes approach and counting with a smile',()=>{
 const p=createPerformancePlan('[[jaco:motion advance+show-four]]\n[[jaco:expression warm]]\nFyra.');
 assert.deepEqual(p.parts[0].cues,[{type:'motion',value:'advance+show-four'},{type:'expression',value:'warm'}]);assert.equal(p.text,'Fyra.');
 assert.ok(createPerformancePlan('[[jaco:motion advance+shell]]\nHej.').parts.every(p=>!p.cues.length));
});
// 2026-11-29: a reply that opened a line with the cue and spoke on the same line was shown without it and she stood still.
test('a cue that opens a spoken line is performed; quoted, mid-line and fenced cues are not',()=>{
  const p=createPerformancePlan('[[jaco:motion show-four]] Här visar jag fyra fingrar!');
  assert.deepEqual(p.parts.flatMap(part=>part.cues),[{type:'motion',value:'show-four'}]);
  assert.equal(p.text,'Här visar jag fyra fingrar!');
  for(const raw of ['`[[jaco:motion advance]]` går framåt.','Skriv [[jaco:motion advance]] så.','```\n[[jaco:motion advance]] x\n```','    [[jaco:motion advance]] exempel','[[jaco:open code]] Så.'])
    assert.deepEqual(createPerformancePlan(raw).parts.flatMap(part=>part.cues),[],raw);
});
