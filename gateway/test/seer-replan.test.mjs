// The planner's replan endpoint in a real SEER process, with a model server that answers over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

async function start(t, answer) {
  const prompts = [];
  const model = http.createServer((req, res) => {
    let data = ''; req.on('data', c => data += c); req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') return res.end(JSON.stringify({ object: 'list', data: [{ id: 'local-test' }] }));
      const user = JSON.parse(data).messages.map(m => m.content).join('\n'); prompts.push(user);
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(answer(user)) }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise(r => model.listen(0, '127.0.0.1', r));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-seer-replan-')), token = 'seer-replan-test-1234567890abcdef';
  const child = spawn(process.execPath, ['gateway/src/seer.mjs'], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, SEER_PORT: '0', SEER_STATE_DIR: path.join(root, 'seer'),
    JACO_STATE_DIR: root, JACO_GATEWAY_TOKEN: token, JACO_RUNTIME_URL: 'http://127.0.0.1:9', JACO_WORKPLACE_REQUIRED: '0', JACO_WORKPLACE_URL: 'http://127.0.0.1:9', A2ACOLONY_SYNC_INTERVAL_MS: '0',
    JACO_ALLOW_PAID_MODELS: '0', JACO_SEER_PROVIDER_PREFERENCE: 'llamacpp', JACO_LLAMACPP_URL: `http://127.0.0.1:${model.address().port}/v1`, JACO_LLAMACPP_MODEL: 'local-test',
    JACO_LITERT_URL: 'http://127.0.0.1:9/v1', OLLAMA_BASE_URL: 'http://127.0.0.1:9' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise(r => child.once('exit', r));
  t.after(async () => { child.kill(); await exited; model.closeAllConnections(); model.close(); fs.rmSync(root, { recursive: true, force: true }); });
  let out = ''; child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);
  let port; for (let i = 0; i < 400 && !port; i++) { port = /JACO_SEER_LISTENING port=(\d+)/.exec(out)?.[1]; if (!port) await new Promise(r => setTimeout(r, 25)); }
  assert.ok(port, out);
  const call = async (route, body) => { const r = await fetch(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
  return { call, prompts };
}

const moves = [{ key: 'a', title: 'Find the page', objective: 'Find it', status: 'VERIFIED', result: 'It is example.com', evidence: 1 }, { key: 'b', title: 'Read by click', objective: 'Click it', status: 'FAILED' }];

test('a failed step gets another approach with its reason; a finished goal is checked; an ended goal is refused', { timeout: 40000 }, async t => {
  const { call, prompts } = await start(t, user => /Every step is verified/.test(user)
    ? { goal_met: true, reason: 'The report exists', steps: [] }
    : { goal_met: true, reason: 'Fetch it instead', steps: [{ key: 's1', title: 'Fetch the page', description: 'Fetch it', depends_on: ['a'], external_spend: 0 }, { key: 's2', title: 'Pay', description: 'Pay', depends_on: ['s1'], external_spend: 5 }] });
  const { data: { goal } } = await call('/cortex/strategy/start', { goal: 'Summarise the page' });
  const failed = await call('/cortex/replan', { goal_id: goal.id, objective: 'x', moves, failed: { key: 'b', title: 'Read by click', objective: 'Click it', reason: 'NOVA_PLANNER_BLOCKED:the button is hidden' } });
  assert.equal(failed.status, 200, JSON.stringify(failed.data));
  assert.equal(failed.data.goal_met, false, 'a goal with a failed step is never met');
  assert.deepEqual(failed.data.steps[0].dependencies, ['a']);
  assert.equal(failed.data.steps[1].external_spend, 5);
  assert.match(prompts.at(-1), /the button is hidden/); assert.match(prompts.at(-1), /It is example\.com/); assert.match(prompts.at(-1), /Summarise the page/);
  const done = await call('/cortex/replan', { goal_id: goal.id, moves: [moves[0]], failed: null });
  assert.equal(done.data.goal_met, true); assert.deepEqual(done.data.steps, []);
  await call(`/cortex/strategy/goals/${goal.id}/cancel`, { confirm: true, reason: 'operator' });
  assert.equal((await call('/cortex/replan', { goal_id: goal.id, moves, failed: { key: 'b' } })).data.error, 'PLAN_GOAL_NOT_ACTIVE');
});

test('an answer without steps for a failed step is an error, never a silent stop', { timeout: 40000 }, async t => {
  const { call } = await start(t, () => ({ goal_met: false, reason: 'no idea', steps: [] }));
  assert.equal((await call('/cortex/replan', { goal_id: 'g1', intuition: 'Do it', moves, failed: { key: 'b' } })).data.error, 'PLANNER_INVALID_PLAN');
});
