import {test} from 'node:test';
import assert from 'node:assert/strict';
import {summarizeTaskProgress} from '../../runtime/src/lib/workspaceActions.mjs';
test('uses runtime counters and excludes closed missions',()=>{
 const data={statusCounts:{ACTIVE:1,DONE:181,CANCELLED:180},missions:[{id:'m1',status:'ACTIVE',execution:{verifiedActions:3,failedActions:5,remaining:[]},preflight:{status:'BLOCKED',blockers:['RUNTIME_PREFLIGHT_UNAVAILABLE']}},{id:'m2',status:'DONE'}]};
 const s=summarizeTaskProgress(data);
 assert.equal(s.active.length,1);assert.equal(s.active[0].verified,3);assert.equal(s.active[0].failed,5);assert.equal(s.active[0].blocked,true);
 assert.equal(s.counts.find(c=>c.status==='DONE').value,181);
 assert.equal('percent' in s.active[0],false);
});
test('recent receipts use timestamps and do not treat unknown or unverified as success',()=>{
 const s=summarizeTaskProgress({missions:[{id:'m',status:'ACTIVE',receipts:[
 {at:'2026-12-01T11:41:05Z',ok:false,verified:false},
 {at:'2026-12-01T11:41:02Z',ok:true,verified:true},
 {at:'2026-12-01T11:41:06Z',ok:true,verified:false},
 {at:'2026-12-01T11:41:07Z',ok:true,verified:true,outcomeUnknown:true}]}]});
 const p=s.active[0];assert.equal(p.verified,null);assert.equal(p.failed,null);
 assert.deepEqual(p.points.map(x=>[x.verified,x.failed,x.unknown]),[[1,0,0],[1,1,0],[1,1,1],[1,1,2]]);
});
test('missing data remains unknown; invalid and negative counters are not invented',()=>{
 const s=summarizeTaskProgress({missions:[{id:'x',status:'ACTIVE',execution:{verifiedActions:-1,failedActions:'3'}}],statusCounts:{ACTIVE:1,WRONG:-1}});
 assert.equal(s.active[0].verified,null);assert.equal(s.active[0].failed,null);assert.equal(s.active[0].remaining,null);
 assert.deepEqual(s.counts,[{status:'ACTIVE',value:1}]);
});
