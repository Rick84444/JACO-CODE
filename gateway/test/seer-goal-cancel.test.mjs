// Real SEER process over HTTP: stopping a graph must not end its strategic goal (2026-10-31: cancelling
// an A2A task from Aura also cancelled the operator's Aura goal). Ending the goal is a separate decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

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
      SEER_AUTONOMY_LOOP_MS: '0', SEER_GOVERNOR_INTERVAL_MS: '0', A2ACOLONY_SYNC_INTERVAL_MS: '0',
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

test('stale legacy governor settings cannot start a second agent or plan goal-less work', { timeout: 15000 }, async t => {
  const call = await startSeer(t, { SEER_GOVERNOR_INTERVAL_MS: '60000' });
  // The historical value is still present, but the 1.5-second legacy
  // startup-governor callback must not run without a fresh Aura opt-in.
  await call('/cortex/memory', { key: 'seer.operator_primary_goal', value: {}, source: 'operator' });
  const health = await call('/health');
  assert.equal(health.data.agent_identity, 'aura');
  assert.equal(health.data.independent_governor_enabled, false);
  await new Promise(resolve => setTimeout(resolve, 1700));
  const events = (await call('/cortex/events')).data;
  assert.ok(!events.some(event => event.type === 'development_cycle.governor_turn'),
    'stale SEER_GOVERNOR_INTERVAL_MS must not trigger independent model reasoning');
  const graphs = (await call('/cortex/mission-graphs')).data;
  assert.equal((Array.isArray(graphs) ? graphs : graphs.graphs || []).length, 0,
    'no graph may be planned without an operator goal');
});

test('a real strategy adapter fences Aura Core control without exposing the lease in health', {timeout:20000}, async t=>{
  const call=await startSeer(t);
  const initial=(await call('/health')).data;
  assert.equal(initial.aura_control.owner,'aura-fallback');
  assert.equal(initial.aura_control.runtimeConsolidated,false);
  const grant=await call('/cortex/aura/control/claim',{owner:'aura-core'});
  assert.equal(grant.status,201);
  assert.equal(grant.data.owner,'aura-core');
  assert.ok(typeof grant.data.token==='string' && grant.data.token.length>=30);
  const whileOwned=(await call('/health')).data;
  assert.equal(whileOwned.aura_control.owner,'aura-core');
  assert.doesNotMatch(JSON.stringify(whileOwned),new RegExp(grant.data.token));
  const duplicate=await call('/cortex/aura/control/claim',{owner:'aura-core'});
  assert.equal(duplicate.status,400);
  assert.equal(duplicate.data.error,'AURA_CONTROL_LEASE_HELD');
  const stale=await call('/cortex/aura/control/tick',{token:'not-the-token'});
  assert.equal(stale.status,400);
  assert.equal(stale.data.error,'AURA_CONTROL_LEASE_INVALID');
  const valid=await call('/cortex/aura/control/tick',{token:grant.data.token});
  assert.equal(valid.status,200);
  assert.equal(valid.data.ok,true);
  assert.deepEqual(valid.data.phases,['reconcile'],'planning was disabled in this fixture');
  const released=await call('/cortex/aura/control/release',{token:grant.data.token});
  assert.equal(released.status,200);
  assert.equal(released.data.owner,'aura-fallback');
  assert.equal((await call('/health')).data.aura_control.owner,'aura-fallback');
});

test('Core lease suppresses an explicitly opted-in legacy SEER governor watchdog', {timeout:20000}, async t=>{
  const call=await startSeer(t,{
    JACO_AURA_LEGACY_GOVERNOR:'1',
    SEER_GOVERNOR_INTERVAL_MS:'1000',
    SEER_AUTONOMY_LOOP_MS:'0',
  });
  const grant=await call('/cortex/aura/control/claim',{owner:'aura-core'});
  assert.equal(grant.status,201);
  const health=(await call('/health')).data;
  assert.equal(health.independent_governor_enabled,true,'test intentionally enables the old governor');
  assert.equal(health.aura_control.owner,'aura-core');
  await new Promise(resolve=>setTimeout(resolve,1700));
  const events=(await call('/cortex/events')).data;
  assert.equal(events.filter(e=>e.type==='development_cycle.governor_turn').length,0,
    'an old governor timer cannot invoke model reasoning while Core holds ownership');
  await call('/cortex/aura/control/release',{token:grant.data.token});
});
test('HTTP admissions retain all three goal IDs during a blocked planning turn', { timeout: 25000 }, async t => {
  const {createServer}=await import('node:http');
  let firstRequest=false, release;
  const gate=new Promise(r=>release=r);
  const fixture=createServer(async(req,res)=>{
    let raw=""; for await(const part of req) raw+=part;
    if(req.method!=='POST'){res.writeHead(404).end('{}');return;}
    if(raw.includes('QUEUE_CHAT_PROBE')) {res.setHeader('content-type','application/json');return res.end(JSON.stringify({choices:[{message:{content:'CHAT_READY'}}]}));}
    if(!firstRequest){firstRequest=true;await gate;}
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:'{"candidates":[]}'}}]}));
  });
  await new Promise(r=>fixture.listen(0,'127.0.0.1',r));
  t.after(()=>{release();fixture.closeAllConnections();fixture.close();});
  const base='http://127.0.0.1:'+fixture.address().port;
  const call=await startSeer(t,{JACO_SEER_LOCAL_PROVIDER:'litert',JACO_SEER_LOCAL_CHAT_URL:base+'/v1/chat/completions',JACO_SEER_LOCAL_MODEL:'harness-fixture',JACO_SEER_LOCAL_SOURCE:'test-fixture'});
  const admit=async n=>call('/cortex/strategy/start',{goal:'Read-only harness smoke '+n,request_id:'harness-'+n,invariants:['observation_only']});
  const a=await admit(1);
  assert.equal(a.status,201);
  await until(()=>firstRequest,Boolean);
  const b=await admit(2),c=await admit(3),replay=await admit(2);
  assert.equal(b.status,201);assert.equal(c.status,201);
  assert.equal(replay.status,200);assert.equal(replay.data.goal.id,b.data.goal.id);
  assert.equal((await call('/health')).status,200);
  const chat=await call('/cortex/brain',{system:'test mode',user:'QUEUE_CHAT_PROBE',max_tokens:32});
  assert.equal(chat.status,200);assert.match(JSON.stringify(chat.data),/CHAT_READY/);
  release();
  const expected=[a,b,c].map(x=>'operator-goal:'+x.data.goal.id);
  await until(async()=> (await call('/cortex/events')).data.filter(e=>e.type==='development_cycle.governor_turn').reverse().map(e=>e.payload.event_key), arr=>arr.length>=3,8000).then(order=>assert.deepEqual(order,expected));
});

test('real SEER restart resumes waiting HTTP goals from SQLite without replaying the interrupted turn', { timeout: 25000 }, async t => {
  const {createServer}=await import('node:http');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-seer-restart-'));
  let entered=false, release;
  const gate=new Promise(r=>release=r);
  const fixture=createServer(async(req,res)=>{
    for await(const _ of req) {}
    if(req.method!=='POST'){res.writeHead(404).end('{}');return;}
    if(!entered){entered=true;await gate;}
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:'{"candidates":[]}'}}]}));
  });
  await new Promise(r=>fixture.listen(0,'127.0.0.1',r));
  const env={SEER_STATE_DIR:path.join(root,'seer'),JACO_SEER_LOCAL_PROVIDER:'litert',
    JACO_SEER_LOCAL_CHAT_URL:'http://127.0.0.1:'+fixture.address().port+'/v1/chat/completions',
    JACO_SEER_LOCAL_MODEL:'restart-fixture',JACO_SEER_LOCAL_SOURCE:'test-fixture',JACO_LLAMACPP_AUTODETECT:'0'};
  let before, after;
  try {
    before=await startSeer(t,env);
    const admit=async n=>before('/cortex/strategy/start',{goal:'Read-only restart smoke '+n,request_id:'restart-'+n,invariants:['observation_only']});
    const first=await admit(1);
    assert.equal(first.status,201);
    await until(()=>entered,Boolean);
    const second=await admit(2), third=await admit(3);
    assert.equal(second.status,201);assert.equal(third.status,201);
    await before.close();release();
    after=await startSeer(t,env);
    const a='operator-goal:'+first.data.goal.id;
    const expected=[first,second,third].map(x=>'operator-goal:'+x.data.goal.id);
    const events=await until(async()=> (await after('/cortex/events')).data, events=>events.filter(e=>e.type==='development_cycle.governor_turn').length>=3);
    assert.deepEqual(events.filter(e=>e.type==='development_cycle.governor_turn').reverse().map(e=>e.payload.event_key),expected);
    assert.deepEqual(events.filter(e=>e.type==='development_cycle.interrupted').map(e=>e.payload.event_key),[a]);
  } finally {
    release();
    if(after)await after.close();
    if(before)await before.close();
    fixture.closeAllConnections();
    await new Promise(resolve=>fixture.close(resolve));
    fs.rmSync(root,{recursive:true,force:true});
  }
});
