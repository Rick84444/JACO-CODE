import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {KnowledgeStore} from './continuum/knowledgeStore.mjs';
import {readMotionStyle,learnMotionStyle,STYLE_ID} from './auraMotionStyleMemory.mjs';
test('operator feedback is bounded and survives reopening the canonical memory',()=>{
 const dir=mkdtempSync(join(tmpdir(),'jaco-style-'));
 try{
  const store=new KnowledgeStore(dir,{append:()=>{}});
  assert.deepEqual(readMotionStyle(store),{pace:1,expressiveness:1,feedbackCount:0});
  assert.equal(learnMotionStyle(store,'shell'),null);
  for(let i=0;i<80;i++)learnMotionStyle(store,'calmer');
  const reopened=new KnowledgeStore(dir,{append:()=>{}}),style=readMotionStyle(reopened);
  assert.equal(style.pace,.8);assert.equal(style.expressiveness,.7);assert.equal(style.feedbackCount,80);
  const k=reopened.get(STYLE_ID);assert.equal(k.verificationStatus,'UNVERIFIED');assert.equal(k.reusable,false);
  assert.equal(learnMotionStyle(reopened,'keep').feedbackCount,81);
  assert.deepEqual(learnMotionStyle(reopened,'reset'),{pace:1,expressiveness:1,feedbackCount:0});
 }finally{rmSync(dir,{recursive:true,force:true});}
});
