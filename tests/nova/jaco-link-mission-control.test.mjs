import test from 'node:test';
import assert from 'node:assert/strict';
import { liveMissionControls, planView } from '../../runtime/src/server/connected/auraPlan.mjs';
import { permittedRemoteCall, validateRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';

test('live mission is controllable even if unrelated finished missions fill the history', () => {
  const done = Array.from({length: 35}, (_, i) => ({id: 'complete-'+i, status:'DONE'}));
  const pending = { id:'mission-test-1', status:'ACTIVE', phase:'PLANNING', goal:'private body', receipts:[{ok:true,verified:true,data:'private result'}] };
  const views = liveMissionControls([...done,pending], id=>id===pending.id?pending:{status:'DONE'});
  assert.equal(views.length, 25);
  assert.deepEqual(views[0], {
    id:pending.id,status:'ACTIVE',phase:'PLANNING',paused:false,cancelRequested:false,
    verifiedActions:1,actionCount:1,controls:{pause:true,resume:false,steer:true,cancel:true},
  });
  assert.equal(views[1].controls.cancel,false);
  assert.doesNotMatch(JSON.stringify(views),/private/);
});

test('pause is reflected as an object, cancellation pending disables all controls, and failures are not receipts', () => {
  const pending = {id:'mission-test',status:'ACTIVE',phase:'EXECUTING',paused:{at:1},cancelRequested:true,receipts:[{verified:true,ok:false}]};
  const paused = {...pending,id:'mission-paused',cancelRequested:false};
  const blocked = {...pending,id:'mission-blocked',status:'BLOCKED',paused:null,cancelRequested:false};
  const [a,b,c] = liveMissionControls([pending,paused,blocked], id=>({[pending.id]:pending,[paused.id]:paused,[blocked.id]:blocked})[id]);
  assert.equal(a.paused,true);
  assert.equal(a.verifiedActions,0);
  assert.deepEqual(a.controls,{pause:false,resume:false,steer:false,cancel:false});
  assert.equal(b.controls.resume,true);
  assert.equal(c.controls.resume,false);
  assert.equal(c.controls.cancel,true);
  assert.deepEqual(liveMissionControls([{id:'../secret',status:'ACTIVE'}],()=>pending),[]);
});

test('Link pause and resume use only the explicit paired mission routes', () => {
  const prefix='/api/aura/workbench/missions/mission-test-1/';
  for (const op of ['pause','resume','cancel','steer']){
    assert.ok(permittedRemoteCall('POST',prefix+op));
    assert.ok(validateRemoteCall({type:'rpc',id:'request-01',method:'POST',path:prefix+op,body:{}}).ok);
    assert.ok(!permittedRemoteCall('GET',prefix+op));
    assert.ok(!permittedRemoteCall('POST',prefix+op+'?id=other'));
  }
  for(const path of ['/api/shell', '/api/connected/nova/current', prefix+'delete', prefix+'pause/../resume', prefix+'%70ause'])
    assert.ok(!permittedRemoteCall('POST',path));
});

test('plan projection keeps Rick’s intention and only shows the actual saved reason for a replan', () => {
  const graph = {
    id:'graph-test', objective:'Find another safe way', policy:{intuition_id:'locked',intuition_statement:'Keep the original intent'},
    nodes:[{key:'old',status:'SUPERSEDED',title:'Unreachable service'},{key:'new',status:'VERIFIED',title:'Local check',evidence_refs:['bus:42']}],
    replans:[{created_at:1700000000,reason:'The previous service was unavailable',failed_node_key:'old',replacement_node_key:'new'}],
  };
  const out=planView(graph,{language:'sv'});
  assert.equal(out.intuition,'Keep the original intent');
  assert.equal(out.intuitionId,'locked');
  assert.deepEqual(out.progress,{done:1,total:1});
  assert.equal(out.changes[0].reason,'The previous service was unavailable');
  assert.deepEqual(out.nodes[1].evidenceRefs,['bus:42']);
  assert.deepEqual(planView({...graph,replans:[]}).changes,[]);
});
