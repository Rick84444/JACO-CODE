import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RECORDED_CHANNELS as C} from '../lib/auraRecordedMotion.mjs';
import {readRecordedMotionFile} from './auraRecordedMotionHost.mjs';
test('disabled by default; local file is bounded, validated and stripped of metadata',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jaco-recorded-motion-'));
 try{
  assert.equal(await readRecordedMotionFile({}),null);
  assert.equal(await readRecordedMotionFile({JACO_RECORDED_MOTION_FILE:'relative.json'}),null);
  const path=join(root,'clip.json'),env={JACO_RECORDED_MOTION_FILE:path};
  await writeFile(path,'invalid');assert.equal(await readRecordedMotionFile(env),null);
  await writeFile(path,' '.repeat(2*1024*1024+1));assert.equal(await readRecordedMotionFile(env),null);
  const raw={schema:'jaco.recorded-motion.v1',source:'authorized-video',channels:[...C],privateMetadata:'not returned',clips:[{id:'listen',mode:'listening',privatePath:'not returned',frames:Array.from({length:121},(_,i)=>[i/30,...C.map(()=>.2)])}]};
  await writeFile(path,JSON.stringify(raw));
  const result=await readRecordedMotionFile(env);assert.equal(result?.clips.length,1);
  assert.equal(result.privateMetadata,undefined);assert.equal(result.clips[0].privatePath,undefined);
 }finally{await rm(root,{recursive:true,force:true});}
});
