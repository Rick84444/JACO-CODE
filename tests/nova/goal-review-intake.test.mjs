import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createGoalIntake,awaitingPlans,canonicalPlanRows} from '../../runtime/src/server/connected/auraPlan.mjs';
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-review-goal-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'intake.json'),at=Date.now();let on=true,clock=at;
 const reopen=()=>createGoalIntake({file,now:()=>clock,canReview:()=>on});
 const request={requestId:'mcp-review-'+ 'a'.repeat(64),goal:'Synthetic fixture review receipt',reviewerExpiresAt:at+60000};
 return {file,reopen,request,at,off:()=>{on=false;},expire:()=>{clock=at+60000;}};
}
test('review-only goal survives restart, has immutable exact id and no dispatch',t=>{
 const f=fixture(t),first=f.reopen().review(f.request);
 assert.match(first.goalId,/^review-[a-f0-9]{64}$/);assert.equal(first.execution,'NOT_STARTED');assert.equal(first.admissionVerified,true);
 const replay=f.reopen().review(f.request);assert.equal(replay.goalId,first.goalId);assert.equal(replay.duplicate,true);
 assert.throws(()=>f.reopen().review({...f.request,goal:'Changed user goal'}),/GOAL_REVIEW_CONFLICT/);
 const stored=f.reopen().list();assert.equal(stored.length,1);assert.equal(stored[0].engine,'none');assert.equal(stored[0].objective,f.request.goal);
 const planned=awaitingPlans([],stored,[],{now:f.at});assert.equal(planned[0].status,'REVIEW_ONLY_NOT_DISPATCHED');assert.equal(planned[0].pickup.cause,'REVIEW_ONLY_NO_EXECUTION');assert.deepEqual(planned[0].nodes,[]);
});
test('off, expired, corrupt and busy state refuse review intake without mutation',t=>{
 const f=fixture(t);f.off();assert.throws(()=>f.reopen().review(f.request),/GOAL_REVIEW_ONLY_DISABLED/);assert.equal(fs.existsSync(f.file),false);
 const g=fixture(t);g.expire();assert.throws(()=>g.reopen().review(g.request),/GOAL_REVIEW_EXPIRED/);assert.equal(fs.existsSync(g.file),false);
 const h=fixture(t);fs.writeFileSync(h.file,'corrupt');assert.throws(()=>h.reopen().review(h.request),/GOAL_INTAKE_STORE_INVALID/);assert.equal(fs.readFileSync(h.file,'utf8'),'corrupt');
 const j=fixture(t);fs.writeFileSync(j.file+'.lock','active');assert.throws(()=>j.reopen().review(j.request),/GOAL_INTAKE_BUSY/);assert.equal(fs.existsSync(j.file),false);
});
test('normal intake never evicts durable review receipt and review cannot displace active work',t=>{
 const f=fixture(t),receipt=f.reopen().review(f.request);
 for(let i=0;i<42;i++)f.reopen().record({id:'goal'+i,title:'ordinary',objective:'own',requestId:'ordinary'+i});
 assert.equal(f.reopen().review(f.request).goalId,receipt.goalId);
 assert.equal(f.reopen().list().filter(r=>r.mode==='review-only').length,1);
 const graphs=Array.from({length:10},(_,i)=>({id:'normal-'+i,title:'Active',status:'ACTIVE',created_at:Math.floor(f.at/1000),nodes:[]}));
 const rows=canonicalPlanRows({graphs,intake:[f.reopen().list().find(r=>r.id===receipt.goalId)]});
 assert.equal(rows.length,10);assert.ok(rows.every(r=>r.status==='ACTIVE'));
});
test('review route is separate from planner execution and has exact allowlist',async()=>{
 const server=fs.readFileSync(new URL('../../runtime/server.ts',import.meta.url),'utf8');
 const start=server.indexOf("app.post('/api/aura/workbench/link/review-goal'");
 assert.ok(start>0);
 const route=server.slice(start,server.indexOf('const teamFile',start));
 assert.match(route,/goalIntake\.review\(body\)/);assert.doesNotMatch(route,/submitAuraGoal|connectedPlannerChoices|testPlannerModel|novaMissions/);
 const {permittedRemoteCall}=await import('../../site/jacocode.com/link-protocol.mjs');
 assert.equal(permittedRemoteCall('POST','/api/aura/workbench/link/review-goal'),true);
 assert.equal(permittedRemoteCall('GET','/api/aura/workbench/link/review-goal'),false);
});

test('revocation after actual durable write is unknown, never not-sent or another write',t=>{
 const f=fixture(t);let checks=0;
 const actual=createGoalIntake({file:f.file,now:()=>f.at,canReview:()=>++checks<4});
 assert.throws(()=>actual.review(f.request),e=>e.message==='GOAL_REVIEW_RECEIPT_UNKNOWN'&&e.status===503&&!e.preDispatch);
 assert.equal(JSON.parse(fs.readFileSync(f.file,'utf8')).goals.length,1);
 const replay=f.reopen().review(f.request);assert.equal(replay.duplicate,true);
 assert.equal(f.reopen().list().length,1);
});
test('tampered durable review identity refuses new intake and never rewrites the ledger',t=>{
 const f=fixture(t);f.reopen().review(f.request);
 const row=JSON.parse(fs.readFileSync(f.file,'utf8'));row.goals[0].goalHash='0'.repeat(64);
 const tampered=JSON.stringify(row);fs.writeFileSync(f.file,tampered);
 assert.throws(()=>f.reopen().review({...f.request,requestId:'mcp-review-'+'b'.repeat(64)}),/GOAL_INTAKE_STORE_INVALID/);
 assert.equal(fs.readFileSync(f.file,'utf8'),tampered);
});
