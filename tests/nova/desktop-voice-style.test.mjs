import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const stage=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
const start=stage.indexOf('function stageVoiceStyle(');
const end=stage.indexOf('const voice = (() => {',start);
assert.ok(start>=0&&end>start,'stage voice profile not found');
const ctx=vm.createContext({});
vm.runInContext(stage.slice(start,end),ctx);
test('spoken Swedish is lighter and faster, with plain phrasing',()=>{
 const s=ctx.stageVoiceStyle('Absolut. Jag ska nu kontrollera att allt är igång.','sv-SE');
 assert.equal(s.text,'Jag kollar att allt är igång.');assert.equal(s.rate,1.07);assert.equal(s.pitch,1.08);
 assert.equal(ctx.stageVoiceStyle('För närvarande är priset 279 kr.','sv-SE').text,'Just nu är priset 279 kr.');
});
test('leave negations, links and English unchanged',()=>{
 for(const s of ['Jag ska inte kontrollera det.','Sammanfattningsvis: https://example.com'])assert.equal(ctx.stageVoiceStyle(s,'sv-SE').text,s);
 const out=ctx.stageVoiceStyle('I will verify it.','en-US');assert.equal(out.text,'I will verify it.');assert.equal(out.rate,1);assert.equal(out.pitch,1);
});
test('PCM playback lifts pitch while preserving the original media clock for facial cues',()=>{
 const a={preservesPitch:true};ctx.stageAudioStyle(a,1.07);
 assert.equal(a.defaultPlaybackRate,1.07);assert.equal(a.playbackRate,1.07);assert.equal(a.preservesPitch,false);
 ctx.stageAudioStyle(a,1);assert.equal(a.preservesPitch,true);
 assert.match(stage,/at \+= buffer\.duration\/rate/);assert.match(stage,/utterance\.pitch=style\.pitch/);
});

