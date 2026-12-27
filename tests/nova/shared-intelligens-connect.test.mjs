import test from 'node:test';
import assert from 'node:assert/strict';
import { DESKTOP_APPS, focusedWorkspaceUrl, readFocusedWorkspace, parseDesktopCommand } from '../../runtime/src/lib/workspaceActions.mjs';
test('Desktop keeps existing mission command and exposes standalone Cognitive Lab',()=>{
  assert.equal(DESKTOP_APPS.mission.title,'Intelligence Connect');
  assert.equal(DESKTOP_APPS.lab.title,'Cognitive Lab');
  assert.deepEqual(DESKTOP_APPS.lab.calls,[]);
  assert.deepEqual(parseDesktopCommand('/desktop open mission'),{app:'mission',action:'open'});
  assert.deepEqual(parseDesktopCommand('/desktop open lab'),{app:'lab',action:'open'});
});
test('Focused workspaces use the same-origin IDE with encoded goal identity',()=>{
  const id='goal:one&other=unsafe';
  for(const surface of ['intelligence-connect','cognitive-lab']){
    const url=focusedWorkspaceUrl(surface,id);
    assert.ok(url.startsWith('/ide?'));
    assert.deepEqual(readFocusedWorkspace(url.split('?')[1]),{surface,goalId:id,unlinked:false});
  }
  assert.equal(focusedWorkspaceUrl('https://example.com','x'),null);
  assert.equal(readFocusedWorkspace('?view=code'),null);
});
test('Explicit empty workspace cannot acquire an active goal invisibly',()=>{
  assert.deepEqual(readFocusedWorkspace(focusedWorkspaceUrl('intelligence-connect',null).split('?')[1]),{surface:'intelligence-connect',goalId:null,unlinked:true});
  assert.deepEqual(readFocusedWorkspace(focusedWorkspaceUrl('intelligence-connect','@active').split('?')[1]),{surface:'intelligence-connect',goalId:null,unlinked:false});
});
