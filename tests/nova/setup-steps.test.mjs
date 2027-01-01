// The structured start of JACO: every tick comes from what the runtime reports (operator 2026-11-25).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setupSteps, suggestModel, plausibleKey, vaultRows, STEP_IDS, chooseChatGPTPlan } from '../../runtime/operator-stage/setupSteps.mjs';

const ready = { ok: true, runtime: { up: true }, providers: [{ id: 'ollama', active: true }], planner: { provider: 'ollama', model: 'q', reachable: true }, tools: { toolCount: 12 } };
const ids = r => r.steps.map(s => s.id).join(',');

test('the steps come in the operator\'s order', () => {
  assert.deepEqual([...STEP_IDS], ['api', 'brain', 'vault', 'provider', 'activate']);
  assert.equal(ids(setupSteps({})), 'api,brain,vault,provider,activate');
});

test('nothing is ticked before the runtime answers, and the first step is current', () => {
  const r = setupSteps({});
  assert.equal(r.current, 'api'); assert.equal(r.ready, false);
  assert.equal(setupSteps({ error: 'x', report: ready }).current, 'api', 'an error means the runtime cannot be trusted');
});

test('the flow moves api, brain, vault, provider, activate as the report improves', () => {
  const up = { runtime: { up: true }, providers: [], planner: null, tools: { toolCount: 0 } };
  assert.equal(setupSteps({ report: up }).current, 'brain');
  const withModel = { ...up, providers: [{ id: 'gemini', active: true }] };
  assert.equal(setupSteps({ report: withModel, vault: { available: true, keys: ['GROQ_API_KEY'], configured: [] } }).current, 'vault');
  assert.equal(setupSteps({ report: withModel }).current, 'provider', 'nothing to fetch: the vault step is done');
  const verified = { ...withModel, planner: { provider: 'gemini', model: 'm', reachable: true } };
  assert.equal(setupSteps({ report: verified }).current, 'activate');
  const all = setupSteps({ report: ready });
  assert.equal(all.current, null); assert.equal(all.ready, true);
});

test('the vault step is optional: skipping it moves on, but never marks it done', () => {
  const report = { runtime: { up: true }, providers: [{ active: true }], planner: null, tools: { toolCount: 0 } };
  const vault = { available: true, keys: ['A_KEY', 'B_KEY'], configured: ['B_KEY'] };
  const open = setupSteps({ report, vault });
  assert.equal(open.current, 'vault'); assert.equal(open.steps[2].detail, '1 to fetch');
  const skipped = setupSteps({ report, vault, skippedVault: true });
  assert.equal(skipped.current, 'provider'); assert.equal(skipped.steps[2].done, false); assert.equal(skipped.steps[2].skipped, true);
});

test('a model that is connected but has not answered is not a connected provider', () => {
  const r = setupSteps({ report: { runtime: { up: true }, providers: [{ active: true }], planner: { provider: 'gemini', model: 'm', reachable: false }, tools: { toolCount: 9 }, ok: true } });
  assert.equal(r.current, 'provider'); assert.equal(r.steps[3].detail, 'NOT_VERIFIED');
  assert.equal(r.steps[4].done, false, 'tools only count once the model is verified');
});

test('ready needs the agent runtime ok, not only started tools', () => {
  const r = setupSteps({ report: { ...ready, ok: false } });
  assert.equal(r.ready, false); assert.equal(r.current, 'activate');
});

test('a local model is suggested before a cloud one, with its own default', () => {
  const providers = [
    { id: 'gemini', local: false, credentialReady: true, defaultModel: 'g1', models: ['g1', 'g2'] },
    { id: 'ollama', local: true, credentialReady: true, defaultModel: 'missing', models: ['qwen3:0.6b', 'qwen2.5:3b'] },
    { id: 'groq', local: false, credentialReady: false, defaultModel: 'x', models: ['x'] },
  ];
  assert.deepEqual(suggestModel(providers), { provider: 'ollama', model: 'qwen3:0.6b', local: true });
  assert.deepEqual(suggestModel(providers.slice(0, 1)), { provider: 'gemini', model: 'g1', local: false });
  assert.equal(suggestModel([{ id: 'groq', credentialReady: false, models: ['x'] }, { id: 'e', models: [] }]), null);
});

test('only a key-shaped single token is accepted from the field', () => {
  assert.equal(plausibleKey(' AIzaSyExampleExampleExample1234 '), true);
  for (const bad of ['', 'short', 'two words in a key value', 'x'.repeat(401), null]) assert.equal(plausibleKey(bad), false);
});

// Observed 2026-11-26: every Windows vault key was already stored, but Setup listed 14 of them as not fetched,
// because it compared against a list of known service names only. A stored key must show as fetched.
test('a key JACO has stored shows as fetched, whatever its name', () => {
  const vault = { available: true, keys: ['NOVA_X402_PAY_TO', 'GEMINI_API_KEY', 'NEW_KEY'], fetched: ['NOVA_X402_PAY_TO'], configured: ['GEMINI_API_KEY'] };
  assert.deepEqual(vaultRows(vault), [
    { name: 'NOVA_X402_PAY_TO', state: 'FETCHED' },
    { name: 'GEMINI_API_KEY', state: 'PRESENT' },
    { name: 'NEW_KEY', state: 'PENDING' },
  ]);
  const report = { runtime: { up: true }, providers: [{ active: true }] };
  const step = v => setupSteps({ report, vault: v }).steps.find(s => s.id === 'vault');
  assert.equal(step(vault).done, false);
  assert.equal(step(vault).detail, '1 to fetch');
  assert.equal(step({ ...vault, fetched: ['NOVA_X402_PAY_TO', 'NEW_KEY'] }).done, true);
});

test('a ChatGPT plan turned on for chat completes the model steps without a key or local model', () => {
  const report = { runtime: { up: true }, providers: [], planner: {}, tools: { toolCount: 9 }, ok: false };
  const plan = { connected: true, use: { enabled: true, model: 'plan-model' } };
  const r = setupSteps({ report, plan });
  assert.equal(r.ready, true);
  assert.equal(r.steps.find(s => s.id === 'provider').detail, 'chatgpt-plan/plan-model');
  assert.equal(setupSteps({ report, plan: { connected: true, use: { enabled: false } } }).current, 'brain', 'signing in alone connects nothing');
});

test('explicit ChatGPT model selection covers chat and missions exactly once', async()=>{
  const calls=[];const use={enabled:true,model:'fixture-model',backgroundAllowed:true};
  const result=await chooseChatGPTPlan('fixture-model',async(name,body)=>{calls.push({name,body});return {success:true,use}});
  assert.deepEqual(calls,[{name:'use',body:use}]);assert.deepEqual(result,use);
});
test('explicit plan selection rejects missing, stale and chat-only receipts without retry',async()=>{
  const rows=[null,{success:false},{success:true,use:{enabled:true,model:'fixture-model'}},{success:true,use:{enabled:true,model:'fixture-model',backgroundAllowed:false}},{success:true,use:{enabled:true,model:'other',backgroundAllowed:true}},{success:true,use:{enabled:false,model:'fixture-model',backgroundAllowed:true}}];
  for(const result of rows){let calls=0;await assert.rejects(chooseChatGPTPlan('fixture-model',async()=>{calls++;return result}),/MODEL_NOT_CONFIRMED_FOR_CHAT_AND_MISSIONS/);assert.equal(calls,1);}
  let calls=0;await assert.rejects(chooseChatGPTPlan('',async()=>{calls++}),/MODEL_REQUIRED/);assert.equal(calls,0);
  await assert.rejects(chooseChatGPTPlan('fixture-model',async()=>{calls++;throw Error('UNKNOWN_OUTCOME')}),/UNKNOWN_OUTCOME/);assert.equal(calls,1);
});
test('the actually served Desktop provider card and setup share the explicit plan-choice helper',()=>{
  const stage=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
  const setup=fs.readFileSync(new URL('../../runtime/operator-stage/setup.js',import.meta.url),'utf8');
  const index=fs.readFileSync(new URL('../../runtime/operator-stage/index.html',import.meta.url),'utf8');
  assert.match(stage,/await selectChatGPTPlan\(model\)/);assert.match(stage,/Use for chat and missions/);assert.match(stage,/Chat only\. Choose below/);assert.match(stage,/Stop using ChatGPT plan/);
  assert.match(stage,/backgroundAllowed:false/);assert.doesNotMatch(stage,/post\(PLAN\+'\/use',\{enabled:true,model\}\)/);
  assert.match(setup,/chooseChatGPTPlan\(model,planAction\)/);assert.match(setup,/await selectChatGPTPlan\(model.value\)/);assert.match(setup,/Use for chat and missions/);assert.doesNotMatch(setup,/planAction\('use', \{ enabled: true, model: model.value \}\)/);
  assert.match(stage,/\/setup\.js\?v=desktop-access-2/);assert.match(index,/\/stage\.js\?v=desktop-access-2/);
});
