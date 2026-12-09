import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeDesktopWorkspaces,createDesktopWorkspace,saveDesktopWorkspaceLayout,chooseDesktopPlan} from '../../runtime/src/lib/workspaceActions.mjs';
test('each workspace restores its own layout without modifying other views',()=>{
  let s=normalizeDesktopWorkspaces(null,{board:'closed',terminal:'term:core',ide:true});
  s=createDesktopWorkspace(s,'studio','Aura Studio');
  s=saveDesktopWorkspaceLayout(s,'studio',{board:'open',terminal:'term:studio',planId:'p2',split:420});
  const restored=normalizeDesktopWorkspaces(JSON.parse(JSON.stringify(s)));
  assert.equal(restored.activeId,'studio');
  assert.equal(restored.items[0].layout.board,'closed');
  assert.equal(restored.items[0].layout.terminal,'term:core');
  assert.equal(restored.items[0].layout.ide,true);
  assert.equal(restored.items[1].layout.terminal,'term:studio');
  assert.equal(restored.items[1].layout.planId,'p2');
});
test('new workspaces are unbound and duplicates do not overwrite existing workspaces',()=>{
  const base=normalizeDesktopWorkspaces(null);
  const added=createDesktopWorkspace(base,'cloud','Cloud');
  assert.equal(added.items[1].layout.planId,null);
  assert.equal(createDesktopWorkspace(added,'dup','cloud'),added);
});
test('missing selected plan does not silently show a different project plan',()=>{
  const plans=[{identity:'a',status:'ACTIVE'},{identity:'b',status:'DONE'}];
  assert.equal(chooseDesktopPlan(plans,'b').identity,'b');
  assert.equal(chooseDesktopPlan(plans,'missing'),null);
  assert.equal(chooseDesktopPlan(plans,null),null);
  assert.equal(chooseDesktopPlan(plans,'@active').identity,'a');
});
test('corrupt persisted data falls back to safe layout',()=>{
  const s=normalizeDesktopWorkspaces({activeId:'x',items:[null,{id:'x',name:''}]},{board:'minimized'});
  assert.equal(s.activeId,'default');
  assert.equal(s.items[0].layout.board,'minimized');
});
test('workspace switch only updates presentation and explicitly retains shared runtime',()=>{
  const stage=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
  const html=fs.readFileSync(new URL('../../runtime/operator-stage/index.html',import.meta.url),'utf8');
  const section=stage.slice(stage.indexOf('function switchDesktopWorkspace'),stage.indexOf('function chooseWorkspaceTerminal'));
  assert.match(section,/saveWorkspaceLayout\(\)/);
  assert.match(section,/applyDesktopWorkspace\(\)/);
  assert.doesNotMatch(section,/api\(|fetch\(|cancel|abort/);
  assert.match(html,/Chat, runtime and project root are shared/);
});
