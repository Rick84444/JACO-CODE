// Real SEER process over HTTP: stopping a graph must not end its strategic goal (2026-10-31: cancelling
// an A2A task from Aura also cancelled the operator's Aura goal). Ending the goal is a separate decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { registryPlannerEndpoint } from '../../agents/lib/planner-choice.mjs';

async function until(read, accept, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (accept(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error('RUNTIME_RESULT_TIMEOUT');
}

async function startSeer(t, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-seer-goal-cancel-'));
  const token = 'seer-goal-cancel-test-1234567890abcdef';
  const child = spawn(process.execPath, ['gateway/src/seer.mjs'], {
    env: { PATH: process.env.PATH, SEER_PORT: '0', SEER_STATE_DIR: path.join(root, 'seer'),
      JACO_GATEWAY_TOKEN: token, JACO_RUNTIME_URL: 'http://127.0.0.1:9',
      JACO_WORKPLACE_REQUIRED: '0', JACO_WORKPLACE_URL: 'http://127.0.0.1:9',
      A2ACOLONY_SYNC_INTERVAL_MS: '0',
      JACO_ALLOW_PAID_MODELS: '0', JACO_LITERT_URL: 'http://127.0.0.1:9/v1', OLLAMA_BASE_URL: 'http://127.0.0.1:9',
      JACO_SEER_MODEL_DISCOVERY_TIMEOUT_MS: '100', ...env,
    }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => { child.kill(); await exited; fs.rmSync(root, { recursive: true, force: true }); });
  let output = '';
  child.stdout.on('data', data => output += data);
  child.stderr.on('data', data => output += data);
  const port = await until(() => /JACO_SEER_LISTENING port=(\d+)/.exec(output)?.[1], Boolean);
  const call = async (route, payload) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: payload ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(payload ? { body: JSON.stringify(payload) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  call.close=async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited;};
  return call;
}

test('cancelling a graph keeps its goal; the goal ends only on an explicit, confirmed cancel', { timeout: 20000 }, async t => {
  const call = await startSeer(t);
  const goalStatus = async id => (await call('/cortex/strategy/goals?status=')).data.find(goal => goal.id === id)?.status;
  const graphFor = async (goalId, title) => (await call('/cortex/mission-graphs', { title, objective: title,
    policy: { strategic_goal_id: goalId, allowedTasks: ['health-check'] },
    nodes: [{ key: 'observe', objective: 'Observe the runtime' }] })).data;

  const goal = (await call('/cortex/strategy/goals', { statement: 'Observe the local runtime', horizon: 'short' })).data;
  const first = await graphFor(goal.id, 'Off-target work');
  // An old client cannot end a goal by smuggling cancel_goal into a graph request.
  const bypass = await call(`/cortex/mission-graphs/${first.id}/cancel`, { cancel_goal: true, reason: 'bypass' });
  assert.equal(bypass.status, 400);
  assert.equal(bypass.data.error, 'STRATEGIC_GOAL_CANCEL_REQUIRES_CONFIRMED_ROUTE');
  assert.equal((await call(`/cortex/mission-graphs/${first.id}`)).data.status, 'ACTIVE');
  assert.equal(await goalStatus(goal.id), 'active');

  const stopped = await call(`/cortex/mission-graphs/${first.id}/cancel`, { reason: 'stop this work only' });
  assert.equal(stopped.status, 200);
  assert.equal(stopped.data.status, 'CANCELLED');
  assert.equal(await goalStatus(goal.id), 'active', 'stopping a graph must not end its goal');

  const second = await graphFor(goal.id, 'Next attempt');
  const unconfirmed = await call(`/cortex/strategy/goals/${goal.id}/cancel`, { reason: 'end it' });
  assert.equal(unconfirmed.status, 400);
  assert.equal(unconfirmed.data.error, 'GOAL_CANCEL_CONFIRM_REQUIRED');
  assert.equal(await goalStatus(goal.id), 'active');

  const ended = await call(`/cortex/strategy/goals/${goal.id}/cancel`, { confirm: true, reason: 'operator ends the goal' });
  assert.equal(ended.status, 200);
  assert.equal(ended.data.goal.status, 'cancelled');
  assert.deepEqual(ended.data.cancelledGraphs, [second.id]);
  assert.equal((await call(`/cortex/mission-graphs/${second.id}`)).data.status, 'CANCELLED');
});

// The old governor used to create goal-less graphs after a cancelled goal.
// The Aura-only runtime no longer starts a self-scheduled governor. Legacy goal
// clearing remains important, but old timer env values must not revive it.
test('ending the primary goal clears it instead of leaving {} behind', { timeout: 30000 }, async t => {
  const call = await startSeer(t);
  const started = await call('/cortex/strategy/start', { goal: 'Observe the local runtime', horizon: 'short' });
  assert.ok([200, 201].includes(started.status), JSON.stringify(started.data));
  const goalId = started.data.goal?.id || started.data.id;
  assert.equal((await call('/cortex/memory/seer.operator_primary_goal')).data.value?.id, goalId);
  assert.equal((await call(`/cortex/strategy/goals/${goalId}/cancel`, { confirm: true, reason: 'operator ends it' })).status, 200);
  assert.equal((await call('/cortex/memory/seer.operator_primary_goal')).data.value, null, 'the cleared primary goal must not linger as {}');
});

test('SEER is a planning tool: a goal is planned on request, never started, and no control loop exists', { timeout: 20000 }, async t => {
  const call = await startSeer(t);
  const health = (await call('/health')).data;
  assert.equal(health.role, 'planning-tool');
  assert.equal(health.strategic_governor, false);
  assert.ok(!('aura_control' in health) && !('autonomy' in health) && !('development_cycle' in health));
  assert.equal((await call('/cortex/aura/control/claim', { owner: 'aura-core' })).status, 404);

  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-plan-project-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const started = await call('/cortex/strategy/start', { goal: 'Fix the failing login test', project_root: project });
  assert.equal(started.status, 201);
  assert.equal(started.data.planning.owner, 'runtime-gameboard');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await call('/cortex/mission-graphs')).data.length, 0, 'admission alone creates no work');

  const plan = await call('/cortex/plan', { goal_id: started.data.goal.id });
  assert.equal(plan.status, 200);
  assert.equal(plan.data.schema, 'jaco.plan/v1');
  assert.equal(plan.data.intuition, 'Fix the failing login test');
  assert.ok(plan.data.moves.length >= 1);
  assert.equal(fs.realpathSync(plan.data.moves[0].contract.project_root), fs.realpathSync(project));
  assert.equal((await call('/cortex/mission-graphs')).data.length, 0, 'planning never creates SEER-owned execution');

  const noModel = await call('/cortex/strategy/start', { goal: 'Research the market' });
  const refused = await call('/cortex/plan', { goal_id: noModel.data.goal.id });
  assert.equal(refused.status, 400);
  assert.match(refused.data.error, /planner|provider|model/i, 'no model means no plan, never a silent skip');
  assert.equal((await call('/cortex/plan', { goal_id: 'missing-goal' })).data.error, 'PLAN_GOAL_NOT_ACTIVE');
});

test('real SEER rejects changed owner goal, keeps full admitted goal and observation scope', { timeout: 20000 }, async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'JACO-goal-anchor-'));
  const choice=path.join(dir,'choice.json'); fs.writeFileSync(choice,JSON.stringify({provider:'lmstudio',model:'local-model',by:'operator'}));
  const goal='RTX – lanseringsprov för JACO Link: kontrollera hur en andra Windows-dator parkopplas utan att DicksDator försvinner. Läs endast lokal produktkod och hälsostatus. Ingen ändring av system, gamla uppdrag, konto, skärmbehörighet, filer eller produktion. 0 kr, ingen molnreserv.';
  let candidateGoal='Verify DicksDator isolation on target Windows machine'; const requests=[];
  const server=createServer(async(req,res)=>{
    const answer=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
    if(req.url==='/api/connected/nova/planner-providers')return answer({providers:[{name:'lmstudio',model:'local-model',...registryPlannerEndpoint({baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',apiKeyEnv:'LMSTUDIO_API_KEY',credentialConfigured:false})}]});
    if(req.url==='/v1/chat/completions'){let data='';for await(const chunk of req)data+=chunk;requests.push({auth:req.headers.authorization,body:JSON.parse(data)});
      return answer({choices:[{message:{content:JSON.stringify({candidates:[{title:'Kontrollera parkoppling',goal:candidateGoal,nodes:[{key:'read',title:'Läs befintlig status',description:'Kontrollera den befintliga lokala hälsostatusen'}]}]})},finish_reason:'stop'}]});}
    return answer({},404);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); t.after(()=>{server.closeAllConnections();server.close();fs.rmSync(dir,{recursive:true,force:true});});
  const call=await startSeer(t,{JACO_RUNTIME_URL:'http://127.0.0.1:'+server.address().port,JACO_PLANNER_CHOICE_FILE:choice,JACO_AURA_UNIFIED_RUNTIME:'1'});
  const start=await call('/cortex/strategy/start',{goal,invariants:['observation_only'],horizon:'short'});assert.equal(start.status,201);
  const route='/cortex/plan';const payload={goal_id:start.data.goal.id};
  const wrong=await call(route,payload);assert.equal(wrong.status,400,JSON.stringify(wrong.data));assert.equal(wrong.data.error,'PLANNER_GOAL_MISMATCH');
  candidateGoal=goal;const correct=await call(route,payload);assert.equal(correct.status,200,JSON.stringify(correct.data));assert.equal(correct.data.objective,goal);assert.equal(correct.data.intuition,goal);
  assert.ok(correct.data.moves[0].contract.allowed_tasks.includes('health-check'));assert.ok(!correct.data.moves[0].contract.allowed_tasks.includes('repo-write'));assert.ok(!correct.data.moves[0].contract.allowed_tasks.includes('shell'));
  assert.ok(requests.length>=2);assert.ok(requests.every(x=>x.auth===undefined&&x.body.model==='local-model'));
});
