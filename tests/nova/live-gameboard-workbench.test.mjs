import {test} from 'node:test';
import assert from 'node:assert/strict';
import {liveGameboardProjection} from '../../runtime/src/lib/workspaceActions.mjs';
import {adaptiveStrategyInstruction} from '../../agents/lib/aura-strategic-board.mjs';
import {STRATEGIC_AGENT_INSTRUCTIONS} from '../../agents/lib/strategic-context.mjs';
const plan={identity:'graph-A',nodes:[{identity:'step-A',status:'RUNNING'},{identity:'step-B',status:'READY',dependencies:['step-A']}]};
const board={missions:[{identity:'m1',graphId:'graph-A',status:'ACTIVE',verifiedActions:2,actionCount:3},{identity:'other',graphId:'graph-B',status:'ACTIVE'}],activity:[{missionId:'m1',evidenceRef:'bus:1',outcome:'VERIFIED'},{missionId:'other',evidenceRef:'bus:2'}]};
const tasks={success:true,sources:{missions:{available:true}},statusCounts:{ACTIVE:3},missions:[{id:'m1',status:'ACTIVE',execution:{verifiedActions:2,failedActions:1,remaining:[]}},{id:'m2',status:'DONE',execution:{verifiedActions:4,failedActions:0}},{id:'other',status:'ACTIVE'}],network:{planningAvailable:true,nodes:[{graphId:'graph-A',nodeKey:'step-A',missionIds:['m1']},{graphId:'graph-A',nodeKey:'step-B',missionIds:['m2']},{graphId:'graph-B',nodeKey:'step-A',missionIds:['other']}],plans:[{id:'plan:graph-A',replans:[{reason:'known failure'}]}]}};
test('exact canonical graph and task ledger joins, never timestamp association',()=>{
 const p=liveGameboardProjection(board,plan,tasks,[{name:'main',entries:[{command:'git status',at:'same',missionId:'m1'},{command:'ls',at:'same'},{command:'other',missionId:'other'}]}],[{tool:'shell',missionId:'m2'},{tool:'browser'}]);
 assert.deepEqual(p.linked.map(m=>[m.id,m.nodeKey,m.verified,m.failed]),[['m1','step-A',2,1],['m2','step-B',4,0]]);
 assert.equal(p.exactEvents.length,1);assert.equal(p.terminalLinked.length,1);assert.equal(p.terminalGlobal.length,2);
 assert.equal(p.callLinked.length,1);assert.equal(p.callGlobal.length,1);assert.equal(p.replans.length,1);
});
test('unavailable ledger never asserts counts or unverified links',()=>{
 const p=liveGameboardProjection({},plan,{...tasks,sources:{missions:{available:false}}},[],[]);
 assert.equal(p.counts,null);assert.equal(p.taskAvailable,false);assert.equal(p.linked.length,0);
});
test('no selected plan cannot silently claim unrelated work',()=>{
 const p=liveGameboardProjection(board,null,tasks,[{name:'main',entries:[{missionId:'m1'}]}],[]);
 assert.equal(p.linked.length,0);assert.equal(p.terminalGlobal.length,1);assert.equal(p.exactEvents.length,0);
});
test('conflicting graph-node identity is omitted',()=>{
 const p=liveGameboardProjection(board,plan,{...tasks,network:{...tasks.network,nodes:[...tasks.network.nodes,{graphId:'graph-A',nodeKey:'step-B',missionIds:['m1']}]}},[],[]);
 assert.deepEqual(p.conflicts,['m1']);assert.equal(p.linked.some(m=>m.id==='m1'),false);
});
test('runtime strategy explicitly reads blueprint and replans from actual evidence',()=>{
 assert.match(STRATEGIC_AGENT_INSTRUCTIONS,/live blueprint/);assert.match(STRATEGIC_AGENT_INSTRUCTIONS,/planning turn/);
 const prompt=adaptiveStrategyInstruction({id:'m1',goal:'test',status:'ACTIVE',receipts:[]});
 assert.match(prompt,/working blueprint/);assert.match(prompt,/request_replan/);assert.match(prompt,/Unattributed terminal output/);
});