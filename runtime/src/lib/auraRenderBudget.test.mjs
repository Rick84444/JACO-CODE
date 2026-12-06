import test from 'node:test';
import assert from 'node:assert/strict';
import {createRenderBudget} from './auraRenderBudget.mjs';
function feed(g,n,dt,t=0,flags={}){for(let i=0;i<n;i++){t+=dt;g.observe(t,flags);}return t;}
test('healthy 30 FPS retains full scale and reports real interval statistics',()=>{
 const g=createRenderBudget();feed(g,100,1000/30);
 assert.equal(g.scale(),1);assert.ok(Math.abs(g.snapshot().fps-30)<.001);assert.equal(g.snapshot().sampleCount,45);
});
test('sustained slow rendering reduces pixel budget in bounded steps',()=>{
 const g=createRenderBudget();feed(g,400,58);
 assert.equal(g.scale(),.7);assert.ok(g.snapshot().p95Ms>=58);
});
test('recovery requires sustained good windows and cooldown',()=>{
 const g=createRenderBudget();let t=feed(g,400,58);
 t=feed(g,90,33,t);assert.equal(g.scale(),.7);
 feed(g,1000,33,t);assert.equal(g.scale(),1);
});
test('economy, reduced motion and hidden/resumed intervals do not trigger false degradation',()=>{
 const g=createRenderBudget();let t=feed(g,180,66,0,{economy:true});assert.equal(g.scale(),1);assert.equal(g.snapshot(),null);
 t=feed(g,100,33,t);g.reset();t+=600000;feed(g,100,33,t);assert.equal(g.scale(),1);assert.ok(g.snapshot().fps>29);
 feed(g,150,100,t,{still:true});assert.equal(g.snapshot(),null);assert.equal(g.scale(),1);
});
test('one transient long frame cannot change quality',()=>{
 const g=createRenderBudget();let t=feed(g,70,33);t+=1000;g.observe(t);feed(g,100,33,t);assert.equal(g.scale(),1);
});
