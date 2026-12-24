import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectGoalGraph, projectGoalCapabilities, isVisualProjectGoal } from '../../gateway/src/seer-project.mjs';
import { normalizeCodingContract, validateCodingTask } from '../../agents/lib/coding-contract.mjs';
import { createDirectoryProjectWorkspace } from '../../agents/lib/coding-workspace.mjs';
import { createMissionWorktrees } from '../../agents/lib/mission-worktree.mjs';
import { createLiteGoal } from '../../runtime/src/server/connected/liteGoal.mjs';

const goal = 'Utveckla och rendera Blender-modellerna i new-production-v1';
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-visual-')));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  return root;
}
function contractFor(root) {
  return normalizeCodingContract(projectGoalGraph({id:'visual',statement:goal,project_root:root}).nodes[0].contract);
}
test('Blender rendering uses directory mode; integration development stays Git', t => {
  const root=fixture(t);
  const c=contractFor(root);
  assert.equal(c.workspace_mode,'directory');
  assert.equal(c.execution.allow_git_commit,false);
  assert.equal(c.execution.require_git_commit,false);
  assert.equal(c.verification.tests_required,false);
  assert.ok(projectGoalCapabilities(goal).tasks.includes('shell'));
  assert.ok(projectGoalCapabilities(goal).tasks.includes('mcp-write'));
  assert.ok(projectGoalCapabilities(goal).tasks.every(x=>!x.startsWith('git-')));
  assert.equal(isVisualProjectGoal('Fix the Blender MCP integration and render a test'),false);
  const git=normalizeCodingContract(projectGoalGraph({id:'code',statement:'Fix the Blender MCP integration and render a test',project_root:root}).nodes[0].contract);
  assert.equal(git.workspace_mode,undefined);
  assert.equal(git.execution.require_git_commit,true);
  assert.throws(()=>normalizeCodingContract({...c,execution:{...c.execution,allow_git_commit:true}}),/DIRECTORY_GIT_AUTHORITY_DENIED/);
});
test('directory inventory handles large assets without reading all bytes and prohibits Git and text overwrites of assets', async t => {
  const root=fixture(t);
  const asset=path.join(root,'model.blend');
  fs.closeSync(fs.openSync(asset,'w'));
  fs.truncateSync(asset,64*1024*1024);
  const c=contractFor(root);
  const work=createDirectoryProjectWorkspace({root});
  const inventory=work.inspect(c);
  assert.equal(inventory.workspaceMode,'directory');
  assert.equal(inventory.revisionIsMetadataOnly,true);
  assert.ok(inventory.entries.some(x=>x.name==='model.blend'));
  assert.equal(fs.existsSync(path.join(root,'.git')),false);
  assert.throws(()=>validateCodingTask({type:'git-status',data:{}},c),/DIRECTORY_GIT_OR_SERVICE_TASK_DENIED/);
  await assert.rejects(work.execute({type:'repo-write',data:{path:'model.blend',content:'invalid'}},c),/DIRECTORY_ASSET_USE_NATIVE_TOOL/);
  await assert.rejects(work.execute({type:'repo-write',data:{path:'../escape.py',content:'x'}},c),/CONTRACT_PATH_TRAVERSAL/);
  assert.equal(fs.statSync(asset).size,64*1024*1024);
  const write=await work.execute({type:'repo-write',data:{path:'render.py',content:'print("render")'}},c);
  assert.equal(write.verified,true);
  assert.equal(fs.readFileSync(path.join(root,'render.py'),'utf8'),'print("render")');
  fs.mkdirSync(path.join(root,'.git'));
  await assert.rejects(work.execute({type:'repo-list',data:{path:'.'}},c),/PROJECT_DIRECTORY_INSIDE_GIT/);
});
test('directory mode is not a fallback for invalid Git roots and rejects Git ancestry', t => {
  const root=fixture(t);
  const sub=path.join(root,'assets');fs.mkdirSync(sub);
  const worktrees=createMissionWorktrees({stateDir:path.join(os.tmpdir(),'jaco-visual-test-state')});
  assert.throws(()=>worktrees.ensure({projectRoot:sub,missionId:'git-only'}),/PROJECT_NOT_GIT_ROOT/);
  fs.mkdirSync(path.join(root,'.git'));
  assert.throws(()=>createDirectoryProjectWorkspace({root:sub}),/PROJECT_DIRECTORY_INSIDE_GIT/);
});
test('Lite visual goal does not initialize Git and still carries scoped contract', t => {
  const root=fixture(t); let input;
  const r=createLiteGoal({novaMissions:{create:x=>{input=x;return {id:'m1'}}},projectRoot:root,goal,initGit:true,run:()=>assert.fail('Git must not run')});
  assert.equal(r.ok,true);
  assert.equal(r.initialized,false);
  assert.equal(input.contract.workspace_mode,'directory');
  assert.equal(input.projectRoot,root);
  assert.ok(!input.allowedTasks.includes('git-commit'));
  assert.equal(fs.existsSync(path.join(root,'.git')),false);
});
test('read-only visual goals do not gain shell or write tools', () => {
  const caps=projectGoalCapabilities('Inspect Blender models. Read only, change nothing. Do not use the network.');
  assert.equal(caps.readOnly,true);
  for(const task of ['shell','repo-write','repo-edit','mcp-write','desktop-action','web-fetch','mcp-call']) assert.ok(!caps.tasks.includes(task),task);
});
