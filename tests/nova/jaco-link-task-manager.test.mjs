import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { taskManagerSnapshot } from '../../site/jacocode.com/public/link/task-manager.mjs';

const all={pause:true,resume:true,cancel:true,steer:true};
const task=(id,changes={})=>({id,status:'ACTIVE',phase:'READY',controls:all,...changes});
test('Task Manager keeps real queue, active planning, operator waits, and history separate',()=>{
  const snap=taskManagerSnapshot({plans:[{nodes:[{missionId:'planned',title:'Read fixture'}]}],missions:[
    task('queued'),task('planned',{phase:'PLANNING',verifiedActions:0}),task('running',{phase:'EXECUTING',verifiedActions:2}),
    task('pause',{phase:'PLANNING',paused:true}),task('closing',{phase:'EXECUTING',cancelRequested:true}),
    task('blocked',{status:'BLOCKED',phase:'BLOCKED'}),task('stop',{status:'CANCELLED',phase:'CLOSED'}),
  ]});
  assert.equal(snap.total,7);
  assert.deepEqual(snap.buckets.working.map(x=>[x.name,x.verifiedActions]),[['Read fixture',0],['running',2]]);
  assert.deepEqual(snap.buckets.queued.map(x=>x.id),['queued']);
  assert.deepEqual(snap.buckets.waiting.map(x=>x.id),['pause','closing','blocked']);
  for(const key of Object.keys(all)){
    assert.equal(snap.buckets.waiting[1].controls[key],false);
    assert.equal(snap.buckets.history[0].controls[key],false);
  }
});
test('an older host is not displayed as an empty queue, and unknown or repeated records cannot add actions',()=>{
  assert.equal(taskManagerSnapshot({plans:[]}).supported,false);
  const a=taskManagerSnapshot({graphUnavailable:true,missions:[
    task('ok',{phase:'<img>',secret:'not-transported',verifiedActions:-1}),
    task('ok'),task('id/../../wrong'),task('unknown',{status:'SPEC_ONLY'}),task('constructor',{status:'FAKE'}),
  ]});
  assert.equal(a.total,1);
  assert.equal(a.graphUnavailable,true);
  assert.equal(a.buckets.queued[0].phase,null);
  assert.equal(a.buckets.queued[0].verifiedActions,0);
  assert.doesNotMatch(JSON.stringify(a),/not-transported|SPEC_ONLY|<img>/);
});
test('Task Manager is a separate tab and polling cannot run in the background',()=>{
  const html=fs.readFileSync(new URL('../../site/jacocode.com/public/link/remote.html',import.meta.url),'utf8');
  const js=fs.readFileSync(new URL('../../site/jacocode.com/public/link/remote.js',import.meta.url),'utf8');
  assert.match(html,/data-view="tasks">Task Manager/);
  assert.match(html,/id="task-sync"[^>]+role="status"/);
  assert.match(js,/if\(activeView==='tasks'&&document.visibilityState==='visible'\)void refreshTasks\(\)/);
  assert.match(js,/if\(taskPoll\?\.host===host\)return taskPoll.promise/);
  assert.match(js,/if\(host!==selected\|\|taskPoll!==poll\)return/);
});
