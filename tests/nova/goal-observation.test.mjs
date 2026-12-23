import test from 'node:test';
import assert from 'node:assert/strict';
import { observeGraph, compareGraph } from '../../runtime/src/lib/goalObservation.mjs';

const step = (key,status='VERIFIED',evidenceRefs=['bus:1'])=>({key,status,evidenceRefs});
const observe = (...nodes)=>observeGraph({id:'graph',nodes},true);
test('changes in scope, new verification and missing receipts remain distinct',()=>{
  const a=observe(step('a'),step('b','RUNNING'),step('c'));
  const b=observe(step('a','VERIFIED',[' ']),step('b'),step('c','CANCELLED'),step('d'));
  assert.equal(b.verified,2);
  assert.deepEqual(compareGraph(a,b),{gained:['b'],lost:['a'],removed:['c'],added:['d']});
});
test('stale, ambiguous and unrelated graphs cannot supply a comparison',()=>{
  const plan={id:'other',nodes:[step('a')]};
  const base=observe(step('a'));
  assert.equal(compareGraph(base,observeGraph(plan,true)),null);
  assert.equal(observeGraph(plan,false),null);
  assert.equal(observe(step('a'),step('a')),null);
  assert.equal(compareGraph(null,base),null);
});
