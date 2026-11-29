import test from 'node:test';
import assert from 'node:assert/strict';
import {BODY_CHANNELS as C,parseBodyCapture,createBodyCapture,capturedArmTarget} from './auraBodyCapture.mjs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readRecordedBodyFile} from '../server/auraRecordedMotionHost.mjs';
const frame=[.15,-.83,.20,.14,-.43,-.12,-.15,-.83,.20,-.14,-.43,-.12];
const fixture=(mode='idle')=>({schema:'jaco.body-capture.v1',source:'authorized-video',channels:[...C],clips:[{id:mode,mode,frames:Array.from({length:121},(_,i)=>[i/30,...frame.map((v,k)=>k===2?v+.03*Math.sin(i/30):v)])}]});
test('body library rejects invalid anatomy, nonfinite data and gaps',()=>{
 assert.ok(parseBodyCapture(fixture()));
 const x=fixture();x.clips[0].frames[4][1]=3;assert.equal(parseBodyCapture(x),null);
 const y=fixture();y.clips[0].frames[4][2]=NaN;assert.equal(parseBodyCapture(y),null);
 const z=fixture();z.clips[0].frames.splice(8,10);assert.equal(parseBodyCapture(z),null);
});
test('recorded arms scale to target reach, preserve side, and use unit elbow poles',()=>{
 const t=capturedArmTarget(frame,'Left',.56,[.18,1.4,0]);assert.ok(t);assert.ok(t.target[0]>.18);
 const r=capturedArmTarget(frame,'Right',.56,[-.18,1.4,0]);assert.ok(r);assert.ok(r.target[0]<-.18);
 assert.ok(Math.abs(Math.hypot(...t.pole)-1)<1e-8);
 assert.ok(Math.hypot(t.target[0]-.18,t.target[1]-1.4,t.target[2])<=.56*.97+1e-9);
 assert.equal(capturedArmTarget(Array(12).fill(NaN),'Right',.56,[0,0,0]),null);
});
test('explicit gestures block capture; missing mode and reduced motion release it',()=>{
 const player=createBodyCapture(parseBodyCapture(fixture()));
 let p;for(let i=0;i<120;i++)p=player.update('idle',1/60);
 assert.ok(p.active&&p.blend>.95&&p.weights.length===12);
 for(let i=0;i<180;i++)p=player.update('idle',1/60,false,true);
 assert.equal(p.blend,0);assert.equal(p.id,null);
 assert.equal(player.update('listening',.03).active,false);
 assert.equal(player.update('idle',.03,true).blend,0);
});
test('body clips require explicit local configuration and discard unknown metadata',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jaco-body-capture-'));
 try{const file=join(root,'clip.json'),env={JACO_RECORDED_BODY_FILE:file};assert.equal(await readRecordedBodyFile({}),null);
 const raw=fixture();raw.privatePath='not returned';await writeFile(file,JSON.stringify(raw));
 const data=await readRecordedBodyFile(env);assert.equal(data?.schema,raw.schema);assert.equal(data.privatePath,undefined);
 await writeFile(file,'invalid');assert.equal(await readRecordedBodyFile(env),null);
 }finally{await rm(root,{recursive:true,force:true});}
});
