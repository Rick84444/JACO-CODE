import test from 'node:test';
import assert from 'node:assert/strict';
import {createGoalRequestGuard,findAdmission,shareGoalPlanning} from '../../runtime/src/server/connected/goalRecovery.mjs';

test('admission lookup requires unique trusted evidence and projects only safe fields',()=>{
  const requestId='goal-request-1';
  const receipt={requestId,engine:'nova',goalId:'g1',execution:'NOT_VERIFIED',blocked:true};
  const event={actor:'Aura Workbench',verified:true,type:'nova.mission.created',receipt:{...receipt,extra:'private'}};
  assert.deepEqual(findAdmission([event,event],requestId),receipt);
  for(const patch of [{verified:false},{actor:'tool'},{type:'strategy.operator_goal.activated'},
    {receipt:{...receipt,requestId:'another-id'}},{receipt:{...receipt,execution:'DONE'}}]){
    assert.equal(findAdmission([{...event,...patch}],requestId),null);
  }
  assert.equal(findAdmission([event,{...event,receipt:{...receipt,goalId:'g2'}}],requestId),null);
});
test('parallel planners share work per goal and unlock on both rejection and success',async()=>{
  const calls=[];
  const plan=shareGoalPlanning(id=>{
    calls.push(id);
    if(calls.length===1)throw Error('offline');
    return id;
  });
  const group=Array.from({length:24},()=>plan('a'));
  const other=plan('b');
  await assert.rejects(Promise.all(group),/offline/);
  assert.equal(await other,'b');
  assert.equal(await plan('a'),'a');
  await plan('a');
  assert.deepEqual(calls,['a','b','a','a']);
});

test('socket retries cannot repeat admission even before the first receipt exists',()=>{
  const accept=createGoalRequestGuard();
  const body={receiptRecovery:true,requestId:'request-1234'};
  assert.equal(accept(body),true);
  assert.equal(accept({...body}),false);
  assert.equal(accept({...body,requestId:'request-4567'}),true);
  assert.equal(accept({requestId:body.requestId}),true);
});
