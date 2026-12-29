import test from 'node:test';
import assert from 'node:assert/strict';
import { gameboardProjection } from '../../agents/lib/gameboard-fabric.mjs';
import { canonicalPlanRows } from '../../runtime/src/server/connected/auraPlan.mjs';
import { chooseDesktopPlan } from '../../runtime/src/lib/workspaceActions.mjs';
const plans = [
  { id: 'intake', objective: 'New goal', status:'RECEIVED_NOT_VERIFIED', nodes:[], pickup:{cause:'NO_MISSION_GRAPH_YET'} },
  { id: 'queued', objective:'Waiting', status:'ACTIVE', nodes:[{key:'a',title:'A',status:'READY',evidenceRefs:[]}], pickup:{cause:'QUEUED_FOR_EXECUTOR'} },
  { id:'reserved', objective:'Current work', status:'ACTIVE', nodes:[{key:'b',title:'B',status:'RUNNING',evidenceRefs:[]}], pickup:{cause:'MOVE_RESERVED'} }
];
test('desktop reads the canonical active board even when legacy SEER only returns history', () => {
  const board=gameboardProjection({graphs:[{id:'old',status:'VERIFIED',nodes:[]}],canonicalPlans:plans});
  assert.deepEqual(board.plans.map(p=>p.identity),['intake','queued','reserved']);
  assert.equal(board.plans[2].pickup.cause,'MOVE_RESERVED');
  assert.deepEqual(board.plans[2].nodes[0].evidenceRefs,[]);
});
test('automatic workspace selects reserved work over queued and received; explicit selection is unchanged',()=>{
  const rows=plans.map(p=>({...p,identity:p.id}));
  assert.equal(chooseDesktopPlan(rows,'@active').identity,'reserved');
  assert.equal(chooseDesktopPlan(rows,'queued').identity,'queued');
  assert.equal(chooseDesktopPlan([...rows.slice(0,1),{identity:'old',status:'VERIFIED'}],'@active').identity,'intake');
  assert.equal(chooseDesktopPlan(rows,null),null);
});
test('an observed empty canonical view is not replaced with old history',()=>{
  const board=gameboardProjection({graphs:[{id:'old',status:'VERIFIED',nodes:[]}],canonicalPlans:[]});
  assert.deepEqual(board.plans,[]);
});

test('canonical source merges board, intake and legacy without duplicates or fabricated progress', () => {
  const now=Date.now();
  const active={id:'goal:reserved',title:'Real work',objective:'Current work',status:'ACTIVE',created_at:now/1000,updated_at:now/1000,moves:[{key:'b',title:'B',objective:'verify',status:'RESERVED',dependencies:[],evidence_refs:[]}]};
  const competing={id:'old-duplicate',policy:{strategic_goal_id:'reserved'},status:'VERIFIED',nodes:[{key:'x',status:'VERIFIED',evidence_refs:['stale']}]};
  const rows=canonicalPlanRows({graphs:[competing],boardMissions:[active],intake:[{id:'intake',title:'New goal',admittedAt:new Date(now).toISOString()}]});
  assert.deepEqual(rows.map(p=>p.id),['intake','reserved']);
  assert.equal(rows[0].pickup.cause,'NO_MISSION_GRAPH_YET');
  assert.equal(rows[1].pickup.cause,'MOVE_RESERVED');
  assert.deepEqual(rows[1].progress,{done:0,total:1});
  const read=gameboardProjection({graphs:[competing],canonicalPlans:rows});
  assert.equal(chooseDesktopPlan(read.plans,'@active').identity,'reserved');
  assert.deepEqual(read.plans[1].nodes[0].evidenceRefs,[]);
  assert.equal(read.plans[1].simulation.status,'UNAVAILABLE');
});
test('canonical view respects restart cutoff and preserves original evidence on matching legacy graph',()=>{
  const now=Date.now();
  const graph={id:'legacy',objective:'Original',status:'VERIFIED',created_at:now/1000,updated_at:now/1000,nodes:[{key:'v',title:'V',objective:'test',status:'VERIFIED',evidence_refs:['receipt:1']}]};
  const rows=canonicalPlanRows({graphs:[graph],since:now-1000});
  assert.deepEqual(gameboardProjection({graphs:[graph],canonicalPlans:rows}).plans[0].nodes[0].evidenceRefs,['receipt:1']);
  assert.deepEqual(canonicalPlanRows({graphs:[graph],since:now+1000}),[]);
});

test('a verified goal outside the shown window is not listed as waiting for a plan; an unfinished one still is',()=>{
  const at=new Date().toISOString(),seconds=Math.floor(Date.now()/1000);
  const board=(id,status,updated)=>({id:'goal:'+id,title:id,objective:id,status,created_at:seconds-900,updated_at:updated,moves:[{key:'a',title:id,objective:id,status:status==='VERIFIED'?'VERIFIED':'READY',dependencies:[],updated_at:updated}],replans:[]});
  const boardMissions=[...Array.from({length:10},(_,i)=>board('new'+i,'ACTIVE',seconds-i)),board('finished','VERIFIED',seconds-800),board('older','ACTIVE',seconds-800)];
  const rows=canonicalPlanRows({boardMissions,intake:['finished','older'].map(id=>({id,title:id,objective:id,admittedAt:at}))});
  assert.equal(rows.some(r=>r.id==='finished'),false);
  assert.equal(rows.find(r=>r.id==='older').status,'RECEIVED_NOT_VERIFIED');
});
