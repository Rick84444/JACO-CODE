import test from 'node:test';
import assert from 'node:assert/strict';
import {VISEMES,constrainSpeechMouth,emptySpeechPose,sampleSpeechPose,approachSpeechPose} from '../../runtime/src/lib/auraSpeechTimeline.mjs';
test('speech mouth varies with audio and resets on silence, pause and cancellation',()=>{
 const weights=Object.fromEntries(VISEMES.map(n=>[n,0]));
 const read=n=>weights[n]||0,write=(n,v)=>{weights[n]=v;};
 const timeline={ids:new Uint8Array([0,5,3,14]),levels:new Float32Array([.8,.7,.9,0]),duration:.064};
 const pose=emptySpeechPose();
 const frames=[];
 for(const t of [0,.016,.032,.048]){
   sampleSpeechPose(timeline,t,pose);
   VISEMES.forEach((n,i)=>write(n,pose.weights[i]));write('jawOpen',pose.jaw);write('mouthClose',pose.close);
   const jaw=constrainSpeechMouth(read,write,{active:true,hasSignal:true,level:pose.level});
   frames.push({jaw,aa:read('viseme_aa'),pp:read('viseme_PP'),o:read('viseme_O')});
 }
 assert.ok(frames[0].aa>0&&frames[0].jaw>0);assert.ok(frames[1].pp>0&&frames[1].jaw===0);
 assert.ok(frames[2].o>0&&frames[2].jaw>0);assert.deepEqual(frames[3],{jaw:0,aa:0,pp:0,o:0});
 for(const input of [{active:false,hasSignal:true,level:1},{active:true,hasSignal:false,level:1},{active:true,hasSignal:true,level:0}]){
   VISEMES.forEach(n=>write(n,1));write('jawOpen',1);write('mouthClose',1);write('mouthPressLeft',1);write('mouthPressRight',1);
   constrainSpeechMouth(read,write,input);assert.ok(Object.values(weights).every(v=>v===0));
 }
});
test('simultaneous visemes and jaw have a bounded additive budget',()=>{
 const w=Object.fromEntries(VISEMES.map(n=>[n,1]));w.jawOpen=1;
 const read=n=>w[n]||0,write=(n,v)=>w[n]=v;
 constrainSpeechMouth(read,write,{active:true,hasSignal:true,level:.8});
 assert.ok(VISEMES.reduce((sum,n)=>sum+w[n],0)<=.700001);assert.ok(w.jawOpen<=.24);
});
