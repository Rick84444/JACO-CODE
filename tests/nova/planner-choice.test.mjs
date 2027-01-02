// Operator 2026-10-02: switch Nova's planner (e.g. to DeepSeek V4) from the GUI instead of .env.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-planner-choice-'));
process.env.NOVA_STATE_DIR = dir;
process.env.NOVA_BRAIN_MODE = 'direct';
const { orderedBrainProviders, brainCandidates, setConnectedProvidersForTest } = await import('../../agents/hands-off-agent.mjs');
const { openAiChatCompletionsUrl, plannerChoiceFile, validatePlannerChoice, writePlannerChoice, clearPlannerChoice, testPlannerModel } = await import('../../agents/lib/planner-choice.mjs');

const file = path.join(dir, 'provider-preference.json');
const env = { JACO_PLANNER_CHOICE_FILE: file, JACO_PRIMARY_PROVIDER: 'groq' };

test('OpenAI-compatible Ollama URL accepts both bare host and /v1 base', () => {
  assert.equal(openAiChatCompletionsUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(openAiChatCompletionsUrl('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/v1/chat/completions');
});

test('the explicit Aura choice beats the stale environment primary', () => {
  writePlannerChoice(file, { provider: 'deepseek', model: 'deepseek-v4-pro' }, 'operator');
  const chain = orderedBrainProviders(env);
  assert.equal(chain[0].name, 'deepseek');
  assert.equal(chain[0].chosen, true);
  assert.equal(chain.filter(p => p.name === 'deepseek').length, 1);
  assert.deepEqual(brainCandidates(env).map(p => [p.name,p.model]), [['deepseek','deepseek-v4-pro']]);
  clearPlannerChoice(file);
  assert.equal(orderedBrainProviders(env)[0].name, 'groq');
});

test('an operator choice also applies when the environment has no primary', () => {
  writePlannerChoice(file, { provider: 'deepseek', model: 'deepseek-v4-pro' }, 'operator');
  assert.equal(orderedBrainProviders({ JACO_PLANNER_CHOICE_FILE: file })[0].model, 'deepseek-v4-pro');
  clearPlannerChoice(file);
});

test('an agent choice stays free-only and behind the operator primary', () => {
  writePlannerChoice(file, { provider: 'deepseek', model: 'deepseek-v4-pro' }, 'aura-chat');
  assert.equal(orderedBrainProviders(env)[0].name, 'groq');
  assert.equal(orderedBrainProviders(env).find(p => p.name === 'deepseek').chosen, undefined);
  writePlannerChoice(file, { provider: 'openrouter', model: 'qwen/qwen3.8-27b:free' }, 'aura-chat');
  assert.deepEqual(orderedBrainProviders(env).slice(0, 2).map(p => p.name), ['groq', 'openrouter']);
  clearPlannerChoice(file);
});

test('only listed models with a key can be chosen; paid models are on unless JACO_ALLOW_PAID_MODELS=0', () => {
  const keyed = { DEEPSEEK_API_KEY: 'x', JACO_ALLOW_PAID_MODELS: '1' };
  assert.deepEqual(validatePlannerChoice({ provider: 'deepseek', model: 'deepseek-v4-pro' }, keyed), { provider: 'deepseek', model: 'deepseek-v4-pro', paid: true });
  assert.throws(() => validatePlannerChoice({ provider: 'deepseek', model: 'gpt-9' }, keyed), /PLANNER_MODEL_UNKNOWN/);
  assert.throws(() => validatePlannerChoice({ provider: 'nope' }, keyed), /PLANNER_PROVIDER_UNKNOWN/);
  assert.throws(() => validatePlannerChoice({ provider: 'deepseek', model: 'deepseek-v4-pro' }, { JACO_ALLOW_PAID_MODELS: '1', JACO_STATE_DIR: dir }), /PLANNER_KEY_MISSING:DEEPSEEK_API_KEY/);
  assert.throws(() => validatePlannerChoice({ provider: 'deepseek', model: 'deepseek-v4-pro' }, { DEEPSEEK_API_KEY: 'x', JACO_ALLOW_PAID_MODELS: '0' }), /PLANNER_PAID_MODELS_DISABLED/);
  assert.equal(validatePlannerChoice({ provider: 'deepseek', model: 'deepseek-v4-pro' }, { DEEPSEEK_API_KEY: 'x' }).paid, true, 'a configured key is enough');
});

test('Ollama Cloud planner models come from environment', () => {
  const env = { OLLAMA_CLOUD_MODEL: 'gpt-oss:120b', JACO_OLLAMA_CLOUD_MODELS: 'gpt-oss:120b,another-priced-model', OLLAMA_API_KEY: 'x', JACO_ALLOW_PAID_MODELS: '1' };
  assert.deepEqual(validatePlannerChoice({ provider: 'ollama-cloud' }, env), { provider: 'ollama-cloud', model: 'gpt-oss:120b', paid: true });
  assert.deepEqual(validatePlannerChoice({ provider: 'ollama-cloud', model: 'another-priced-model' }, env).model, 'another-priced-model');
});

test('Core, SEER and Nova resolve the same model preference from workspace with explicit override', () => {
  const runtimeDir = path.join(dir, 'runtime');
  const workspace = path.join(dir, 'checkout');
  assert.equal(plannerChoiceFile({ JACO_RUNTIME_DIR: runtimeDir, JACO_WORKSPACE_ROOT: workspace }),
    path.join(workspace, '.jaco', 'state', 'provider-preference.json'));
  assert.equal(plannerChoiceFile({ JACO_RUNTIME_DIR: runtimeDir }),
    path.join(runtimeDir, '.jaco', 'state', 'provider-preference.json'));
  assert.equal(plannerChoiceFile({ JACO_WORKSPACE_ROOT: workspace, JACO_PLANNER_CHOICE_FILE: file }),file);
});

test('explicit operator model cannot silently fall back to a different provider or model', () => {
  const runtimeEnv={ JACO_PLANNER_CHOICE_FILE:file };
  writePlannerChoice(file,{provider:'deepseek',model:'deepseek-v4-pro'},'operator');
  assert.deepEqual(brainCandidates(runtimeEnv).map(p=>[p.name,p.model]),[['deepseek','deepseek-v4-pro']]);
  assert.deepEqual(brainCandidates({...runtimeEnv,JACO_DISABLED_PROVIDERS:'deepseek'}),[],
    'disabled operator provider must defer, not silently use local inferencing');
  assert.deepEqual(brainCandidates({...runtimeEnv,JACO_PRIMARY_PROVIDER:'groq'}).map(p=>[p.name,p.model]),[['deepseek','deepseek-v4-pro']],
    'a stale environment primary cannot replace Aura’s choice');
  assert.deepEqual(brainCandidates({...runtimeEnv,JACO_PRIMARY_PROVIDER:'groq',JACO_DISABLED_PROVIDERS:'deepseek'}),[],
    'unavailable Aura selection cannot reopen a legacy chain');
  clearPlannerChoice(file);
  assert.ok(brainCandidates(runtimeEnv).length>1,'automatic mode retains existing fallback candidates');
});

test('shared operator choice is atomic and private on disk',()=>{
  writePlannerChoice(file,{provider:'groq',model:'openai/gpt-oss-20b'},'operator');
  const value=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(value.model,'openai/gpt-oss-20b');
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(name=>name.endsWith('.tmp')),[]);
  if(process.platform!=='win32')assert.equal(fs.statSync(file).mode&0o777,0o600);
  clearPlannerChoice(file);
});

test('Aura model probe always uses shared Continuum reserve/settle for a metered model', async () => {
  const env = { DEEPSEEK_API_KEY: 'x', JACO_ALLOW_PAID_MODELS: '1' };
  const paths = [];
  const fetchImpl = async (url, init) => {
    paths.push(new URL(url).pathname);
    if (url.endsWith('/reserve')) {
      assert.equal(JSON.parse(init.body).providerId, 'deepseek');
      return Response.json({ success: true, reservationId: 'probe-1' });
    }
    if (url.endsWith('/settle')) return Response.json({ success: true, costUsd: 0.001 });
    assert.equal(JSON.parse(init.body).model, 'deepseek-v4-pro');
    return Response.json({ choices: [{ message: { content: ' OK ' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
  };
  const ok = await testPlannerModel({ provider: 'deepseek', model: 'deepseek-v4-pro' }, { env, fetchImpl });
  assert.equal(ok.ok, true); assert.equal(ok.reply, 'OK'); assert.equal(typeof ok.latencyMs, 'number');
  assert.deepEqual(paths, ['/api/nova/ollama-cost/reserve', '/v1/chat/completions', '/api/nova/ollama-cost/settle']);
});

test('Aura probe refuses unapproved spend or denied reservation before contacting a provider', async () => {
  const calls = [];
  const fetchImpl = async url => { calls.push(new URL(url).pathname); return Response.json({ success: false, error: 'AUTONOMOUS_CLOUD_BURST_LIMIT' }, { status: 403 }); };
  const off = await testPlannerModel({ provider: 'deepseek', model: 'deepseek-flash' }, { env: { DEEPSEEK_API_KEY: 'x', JACO_ALLOW_PAID_MODELS: '0' }, fetchImpl });
  assert.equal(off.ok, false); assert.match(off.error, /PAID_PROVIDER_DISABLED/); assert.deepEqual(calls, []);
  const denied = await testPlannerModel({ provider: 'deepseek', model: 'deepseek-flash' }, { env: { DEEPSEEK_API_KEY: 'x', JACO_ALLOW_PAID_MODELS: '1' }, fetchImpl });
  assert.equal(denied.ok, false); assert.match(denied.error, /AUTONOMOUS_CLOUD_BURST_LIMIT/);
  assert.deepEqual(calls, ['/api/nova/ollama-cost/reserve']);
});

test('Aura model probe releases definite no-charge failures and retains uncertain outcomes', async () => {
  const events = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    events.push(path);
    if (path.endsWith('/reserve')) return Response.json({ success: true, reservationId: 'r' });
    if (path.endsWith('/release') || path.endsWith('/unknown')) return Response.json({ success: true });
    if (path.endsWith('/chat/completions')) return Response.json({ error: { message: 'Insufficient Balance' } }, { status: 402 });
    throw new Error('unexpected request');
  };
  const rejected = await testPlannerModel({ provider: 'deepseek', model: 'deepseek-flash' }, { env: { DEEPSEEK_API_KEY: 'x', JACO_ALLOW_PAID_MODELS: '1' }, fetchImpl });
  assert.equal(rejected.ok, false); assert.equal(rejected.status, 402); assert.match(rejected.error, /Insufficient/);
  assert.deepEqual(events, ['/api/nova/ollama-cost/reserve', '/v1/chat/completions', '/api/nova/ollama-cost/release']);
  const stalledEvents = [];
  const stalled = await testPlannerModel({ provider: 'deepseek', model: 'deepseek-flash' }, {
    env: { DEEPSEEK_API_KEY: 'x', JACO_ALLOW_PAID_MODELS: '1' },
    fetchImpl: async url => {
      const p = new URL(url).pathname; stalledEvents.push(p);
      if (p.endsWith('/reserve')) return Response.json({ success: true, reservationId: 'r2' });
      if (p.endsWith('/unknown')) return Response.json({ success: true });
      throw new Error('The operation was aborted due to timeout');
    },
  });
  assert.equal(stalled.ok, false); assert.match(stalled.error, /timeout/);
  assert.deepEqual(stalledEvents, ['/api/nova/ollama-cost/reserve', '/v1/chat/completions', '/api/nova/ollama-cost/unknown']);
});

test('keyless HTTPS providers remain budgeted; real loopback local models are free', async () => {
  const extra = { team: { label: 'Team', paid: true, keyEnv: null, url: 'https://llm.team.test/v1/chat/completions', models: ['qwen3:32b'] } };
  const metered = [];
  const result = await testPlannerModel({ provider: 'team', model: 'qwen3:32b' }, {
    env: { JACO_ALLOW_PAID_MODELS: '1' }, extra,
    fetchImpl: async (url, init) => {
      const p = new URL(url).pathname; metered.push(p);
      if (p.endsWith('/reserve')) return Response.json({ success: true, reservationId: 'keyless' });
      if (p.endsWith('/settle')) return Response.json({ success: true });
      assert.equal(init.headers.Authorization, undefined);
      return Response.json({ choices: [{ message: { content: 'OK' } }], usage: { prompt_tokens: 2, completion_tokens: 2 } });
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(metered, ['/api/nova/ollama-cost/reserve', '/v1/chat/completions', '/api/nova/ollama-cost/settle']);
  const localCalls = [];
  const local = await testPlannerModel({ provider: 'ollama', model: 'gemma3:4b' }, {
    env: { OLLAMA_BASE_URL: 'http://127.0.0.1:11434/v1' },
    fetchImpl: async url => { localCalls.push(new URL(url).pathname); return Response.json({ choices: [{ message: { content: 'OK' } }] }); },
  });
  assert.equal(local.ok, true);
  assert.deepEqual(localCalls, ['/v1/chat/completions']);
  const refused = await testPlannerModel({ provider: 'ollama', model: 'gpt-oss:120b-cloud' }, {
    env: { OLLAMA_MODEL: 'gpt-oss:120b-cloud' },
    fetchImpl: async () => assert.fail('an Ollama cloud relay cannot be treated as free local inference'),
  });
  assert.equal(refused.ok, false); assert.match(refused.error, /OLLAMA_CLOUD_RELAY_NOT_RESERVABLE/);
});

// Operator 2026-10-13: a provider connected from a URL or a key, and a model the fixed list does not know,
// can be chosen for Nova (they were invisible, so switching "did not work").
import { agentCanUseKey, plannerChoices as _pc, validatePlannerChoice as _validate } from '../../agents/lib/planner-choice.mjs';
const EXTRA = {
  mistral: { label: 'mistral', paid: true, keyEnv: 'MISTRAL_API_KEY', url: 'https://api.mistral.ai/v1/chat/completions', models: ['mistral-large-latest'] },
  ollama: { label: 'ollama (lokal)', paid: false, keyEnv: null, url: 'http://127.0.0.1:11434/v1/chat/completions', models: ['qwen2.5-coder:1.5b'] },
};
test('connected providers are offered next to the fixed ones, merged by name', () => {
  const all = _pc({}, EXTRA);
  assert.ok(all.mistral && all.mistral.models.includes('mistral-large-latest'));
  assert.ok(all.ollama.models.includes('qwen2.5-coder:1.5b'), 'a connected model joins the fixed list');
  assert.ok(all.ollama.models.includes('gemma3:4b'), 'the fixed model stays');
  assert.ok(!_pc({}).mistral, 'without the registry only the fixed list exists');
});
test('a connected provider and any model it serves can be chosen; a fixed one is still held to its list', () => {
  const env = { MISTRAL_API_KEY: 'k', JACO_STATE_DIR: '/nonexistent-state' };
  assert.deepEqual(_validate({ provider: 'mistral', model: 'mistral-small-latest' }, env, EXTRA), { provider: 'mistral', model: 'mistral-small-latest', paid: true });
  assert.throws(() => _validate({ provider: 'mistral', model: 'bad model!' }, env, EXTRA), /PLANNER_MODEL_UNKNOWN/);
  assert.throws(() => _validate({ provider: 'groq', model: 'anything' }, { GROQ_API_KEY: 'k' }), /PLANNER_MODEL_UNKNOWN/);
  assert.throws(() => _validate({ provider: 'mistral', model: 'm' }, { JACO_STATE_DIR: '/nonexistent-state' }, EXTRA), /PLANNER_KEY_MISSING/);
  assert.throws(() => _validate({ provider: 'nope', model: 'm' }, env, EXTRA), /PLANNER_PROVIDER_UNKNOWN/);
});

test('Nova plans with the operator\'s chosen connected provider, which is not in its fixed chain', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-'));
  const file = path.join(dir, 'provider-preference.json');
  const env = { JACO_PLANNER_CHOICE_FILE: file, MISTRAL_API_KEY: 'k' };
  t.after(() => setConnectedProvidersForTest([]));
  setConnectedProvidersForTest([{ name: 'mistral', url: 'https://api.mistral.ai/v1/chat/completions', envKey: 'MISTRAL_API_KEY', model: 'mistral-large-latest' }]);
  assert.ok(!orderedBrainProviders(env).some(p => p.name === 'mistral'), 'not chosen: not in the chain');
  fs.writeFileSync(file, JSON.stringify({ provider: 'mistral', model: 'mistral-small-latest', by: 'operator' }));
  const first = orderedBrainProviders(env)[0];
  assert.equal(first.name, 'mistral');
  assert.equal(first.model, 'mistral-small-latest', 'the chosen model wins');
  assert.equal(first.chosen, true);
  // a local model chosen by name keeps working through the fixed entry, with the chosen model
  fs.writeFileSync(file, JSON.stringify({ provider: 'ollama', model: 'qwen2.5-coder:1.5b', by: 'operator' }));
  const local = orderedBrainProviders(env)[0];
  assert.equal(local.name, 'ollama'); assert.equal(local.model, 'qwen2.5-coder:1.5b');
});

// 2026-10-31: the GUI saved gemini/models/gemini-2.5-pro-preview-tts as Nova's planner; every turn failed with HTTP 400.
test('speech, embedding, image and video models are never planners', async () => {
  const { nonTextModelKind, readPlannerChoice } = await import('../../agents/lib/planner-choice.mjs');
  for (const [model, kind] of [['models/gemini-2.5-pro-preview-tts', 'tts'], ['text-embedding-004', 'embedding'],
    ['models/gemini-embedding-001', 'embedding'], ['imagen-4.0-generate-001', 'image'], ['veo-3.0-generate-preview', 'video'],
    ['gemini-2.5-flash-native-audio-dialog', 'audio'], ['whisper-large-v3', 'audio'], ['models/aqa', 'attributed-qa']]) {
    assert.equal(nonTextModelKind(model), kind, model);
  }
  for (const model of ['models/gemini-2.5-flash', 'deepseek-v4-pro', 'openai/gpt-oss-120b', 'gemma3:4b', 'qwen/qwen3.8-27b:free'])
    assert.equal(nonTextModelKind(model), null, model);

  const extra = { gemini: { label: 'Gemini', paid: true, keyEnv: null, url: 'https://example.invalid/v1/chat/completions', models: ['models/gemini-2.5-pro-preview-tts', 'models/gemini-2.5-flash'] } };
  assert.throws(() => validatePlannerChoice({ provider: 'gemini', model: 'models/gemini-2.5-pro-preview-tts' }, {}, extra), /PLANNER_MODEL_NOT_TEXT:tts/);
  let called = false;
  const probe = await testPlannerModel({ provider: 'gemini', model: 'models/gemini-2.5-pro-preview-tts' }, { env: {}, extra, fetchImpl: async () => { called = true; } });
  assert.equal(probe.ok, false);
  assert.match(probe.error, /PLANNER_MODEL_NOT_TEXT:tts/);
  assert.equal(called, false);

  // An already saved non-text choice is ignored, not deleted: Nova falls back to its automatic chain.
  const saved = path.join(dir, 'tts-choice.json');
  writePlannerChoice(saved, { provider: 'gemini', model: 'models/gemini-2.5-pro-preview-tts' }, 'operator');
  assert.equal(readPlannerChoice(saved), null);
  assert.ok(fs.existsSync(saved));
  const chain = orderedBrainProviders({ JACO_PLANNER_CHOICE_FILE: saved, GEMINI_MODEL: 'x' });
  assert.equal(chain.some(p => p.chosen), false);
});

test('Aura model probes use the actual runtime PORT and price non-OpenRouter :free providers', async () => {
  const extra = { custom: { label: 'custom', paid: true, keyEnv: null, url: 'https://other.test/v1/chat/completions', models: ['custom-model:free'] } };
  const endpoints = [];
  const probe = await testPlannerModel({ provider: 'custom', model: 'custom-model:free' }, {
    env: { PORT: '4000', JACO_ALLOW_PAID_MODELS: '1' }, extra,
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      endpoints.push(parsed);
      if (parsed.pathname.endsWith('/reserve')) {
        assert.equal(parsed.port, '4000');
        assert.equal(JSON.parse(init.body).providerId, 'custom');
        return Response.json({ success: true, reservationId: 'custom-free-suffix' });
      }
      if (parsed.pathname.endsWith('/settle')) {
        assert.equal(parsed.port, '4000');
        return Response.json({ success: true });
      }
      return Response.json({ choices: [{ message: { content: 'OK' } }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
    },
  });
  assert.equal(probe.ok, true);
  assert.deepEqual(endpoints.map(u => u.pathname), ['/api/nova/ollama-cost/reserve', '/v1/chat/completions', '/api/nova/ollama-cost/settle']);
});

test('Aura and Continuum accept the same model IDs, including @, + and 160 characters', async () => {
  const { validPlannerModelId } = await import('../../agents/lib/planner-choice.mjs');
  const longId = 'p/' + 'm'.repeat(158);
  for (const model of ['team/model@v1', 'team/model+revision', longId]) assert.equal(validPlannerModelId(model), true, model);
  for (const model of ['bad model', 'models?unsafe', 'p/' + 'm'.repeat(159)]) assert.equal(validPlannerModelId(model), false, model);
  const extra = { team: { label: 'Team', paid: true, keyEnv: null, url: 'https://team.example/v1/chat/completions', models: ['team/model@v1', 'team/model+revision', longId] } };
  assert.equal(validatePlannerChoice({ provider: 'team', model: 'team/model@v1' }, {}, extra).model, 'team/model@v1');
  const paths = [];
  const result = await testPlannerModel({ provider: 'team', model: 'team/model@v1' }, {
    env: { JACO_ALLOW_PAID_MODELS: '1' }, extra,
    fetchImpl: async (url, init) => {
      const path = new URL(url).pathname; paths.push(path);
      if (path.endsWith('/reserve')) { assert.equal(JSON.parse(init.body).model, 'team/model@v1'); return Response.json({ success: true, reservationId: 'model-id-test' }); }
      if (path.endsWith('/settle')) return Response.json({ success: true });
      return Response.json({ choices: [{ message: { content: 'OK' } }], usage: { prompt_tokens: 4, completion_tokens: 2 } });
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(paths, ['/api/nova/ollama-cost/reserve', '/v1/chat/completions', '/api/nova/ollama-cost/settle']);
});

test('custom connected provider is the sole candidate when operator pinned it',()=>{
  const dynamic={name:'custom-local',url:'http://127.0.0.1:9000/v1/chat/completions',model:'custom-code-8b',free:true};
  writePlannerChoice(file,{provider:dynamic.name,model:dynamic.model},'operator');
  setConnectedProvidersForTest([dynamic]);
  try {
    const candidates=brainCandidates({JACO_PLANNER_CHOICE_FILE:file});
    assert.deepEqual(candidates.map(p=>[p.name,p.model]),[[dynamic.name,dynamic.model]]);
    assert.equal(candidates[0].chosen,true);
  } finally {
    setConnectedProvidersForTest([]);
    clearPlannerChoice(file);
  }
});

test('unified Aura refuses automatic local fallback and keeps the exact operator model over env Ollama', () => {
  clearPlannerChoice(file);
  assert.deepEqual(brainCandidates({...env, JACO_AURA_UNIFIED_RUNTIME:'1', JACO_PRIMARY_PROVIDER:undefined}), []);
  writePlannerChoice(file,{provider:'deepseek',model:'deepseek-v4-pro'},'operator');
  const pinned=brainCandidates({...env,JACO_AURA_UNIFIED_RUNTIME:'1',JACO_PRIMARY_PROVIDER:'ollama'});
  assert.deepEqual(pinned.map(p=>[p.name,p.model]),[['deepseek','deepseek-v4-pro']]);
  clearPlannerChoice(file);
});

test('Aura preserves structured fallback on the operator model when native functions are rejected', async () => {
  const { agentChat } = await import('../../agents/hands-off-agent.mjs');
  const selected = { JACO_AURA_UNIFIED_RUNTIME:'1', JACO_PLANNER_CHOICE_FILE:file, OLLAMA_MODEL:'gemma3:4b', OLLAMA_BASE_URL:'http://127.0.0.1:11434' };
  writePlannerChoice(file,{provider:'ollama',model:'gemma3:4b'},'operator');
  let requests = 0;
  try {
    await assert.rejects(agentChat({ messages:[{role:'user',content:'Read a file'}], tools:[{type:'function',function:{name:'repo_read',parameters:{type:'object',properties:{}}}}] },
      async (_url, _init) => {
        requests++;
        return new Response(JSON.stringify({error:{message:'native tool calling unsupported'}}),{status:400,headers:{'content-type':'application/json'}});
      },selected),/NO_PLANNER_AVAILABLE:SELECTED_MODEL_NATIVE_TOOLS_UNSUPPORTED/);
    assert.equal(requests,1,'only the selected provider was contacted');
    await assert.rejects(agentChat({messages:[{role:'user',content:'Continue'}],tools:[]}, async()=>assert.fail('native unsupported model must use structured fallback'),selected),
      /NO_PLANNER_AVAILABLE:SELECTED_MODEL_NATIVE_TOOLS_UNSUPPORTED/);
  } finally { clearPlannerChoice(file); }
});

test('a connected cloud model can be probed unless paid models are explicitly off', async () => {
  // The GUI listed these models as usable while the probe refused them whenever the flag was unset,
  // so only local models could ever be selected for the agent.
  const calls = [];
  const fetchImpl = async url => { calls.push(new URL(url).pathname); return Response.json({ success: false, error: 'DAILY_BUDGET_LIMIT' }, { status: 403 }); };
  const result = await testPlannerModel({ provider: 'deepseek', model: 'deepseek-flash' }, { env: { DEEPSEEK_API_KEY: 'x' }, fetchImpl });
  assert.doesNotMatch(result.error, /PAID_PROVIDER_DISABLED/);
  assert.match(result.error, /DAILY_BUDGET_LIMIT/);
  assert.deepEqual(calls, ['/api/nova/ollama-cost/reserve'], 'the budget reservation is still the gate');
});

test('a key withheld from workers only counts for the agent when it is in the secret store', () => {
  const store = key => ({ get: name => (name === key ? 'stored' : '') });
  assert.equal(agentCanUseKey('HF_TOKEN', { env: { HF_TOKEN: 'from-env' }, store: store('other') }), false);
  assert.equal(agentCanUseKey('HF_TOKEN', { env: {}, store: store('HF_TOKEN') }), true);
  assert.equal(agentCanUseKey('GEMINI_API_KEY', { env: {}, store: store('other') }), true);
  assert.equal(agentCanUseKey(null), true);
});

test('a model that answers text but refuses tools cannot become the planner; a thinking model that only reasoned can', async () => {
  const local = { provider: 'ollama', model: 'm' };
  const env = { OLLAMA_MODEL: 'm' };
  const refused = await testPlannerModel(local, { env, fetchImpl: async (_url, init) => { assert.ok(JSON.parse(init.body).tools?.length); return Response.json({ error: { message: 'm does not support tools' } }, { status: 400 }); } });
  assert.deepEqual([refused.ok, refused.error], [false, 'PLANNER_MODEL_NO_TOOLS']);
  const thinking = await testPlannerModel(local, { env, fetchImpl: async () => Response.json({ choices: [{ message: { content: '', reasoning: 'hmm' } }] }) });
  assert.equal(thinking.ok, true);
});

test('explicit structured llama.cpp probe requires actual text, not native tools or reasoning-only', async()=>{
 const extra={llamacpp:{url:'http://127.0.0.1:9380/v1/chat/completions',models:['bonsai-4b'],paid:false,keyEnv:null}};
 const env={JACO_NOVA_NATIVE_TOOLS:'0',JACO_LOCAL_ONLY:'1',JACO_ALLOW_PAID_MODELS:'0'};
 const call=(message)=>testPlannerModel({provider:'llamacpp',model:'bonsai-4b'},{env,extra,fetchImpl:async(url,init)=>{
   assert.equal(url,extra.llamacpp.url);assert.equal(init.redirect,'error');
   assert.equal(JSON.parse(init.body).tools,undefined);
   return Response.json({choices:[{message}]});
 }});
 const result=await call({content:'OK'});
 assert.equal(result.ok,true);assert.equal(result.verifiedToolCalling,false);assert.equal(result.plannerProtocol,'structured');
 assert.equal((await call({content:' ',reasoning:'still thinking'})).ok,false);
});

test('any custom loopback endpoint can use the explicitly selected structured planner', async()=>{
 const {testPlannerModel}=await import('../../agents/lib/planner-choice.mjs');
 const provider='custom-model-local';
 const extra={[provider]:{url:'http://127.0.0.1:8000/v1/chat/completions',models:['my-model'],paid:false,keyEnv:null}};
 const r=await testPlannerModel({provider,model:'my-model'},{env:{JACO_NOVA_NATIVE_TOOLS:'0',JACO_ALLOW_PAID_MODELS:'0'},extra,fetchImpl:async(url,init)=>{
   assert.equal(url,extra[provider].url);
   assert.equal(JSON.parse(init.body).tools,undefined);
   assert.equal(init.redirect,'error');
   return new Response(JSON.stringify({choices:[{message:{content:'OK'}}]}),{status:200});
 }});
 assert.equal(r.ok,true);
 assert.equal(r.plannerProtocol,'structured');
 assert.equal(r.verifiedToolCalling,false);
});

test('actual Nova uses selected keyless local model without auth or fallback',async()=>{
  const {agentChat}=await import('../../agents/hands-off-agent.mjs');
  const {registryPlannerEndpoint}=await import('../../agents/lib/planner-choice.mjs');
  const endpoint=registryPlannerEndpoint({baseUrl:'http://127.0.0.1:1234/v1',apiKeyEnv:'LMSTUDIO_API_KEY',credentialConfigured:false});
  const chosen={name:'lmstudio',model:'local-model',...endpoint,free:true};
  const localEnv={JACO_PLANNER_CHOICE_FILE:file,JACO_AURA_UNIFIED_RUNTIME:'1',JACO_ALLOW_PAID_MODELS:'0'};
  writePlannerChoice(file,{provider:chosen.name,model:chosen.model},'operator');setConnectedProvidersForTest([chosen]);
  const calls=[];const input={messages:[{role:'user',content:'Read local JACO status only'}],tools:[]};
  try {const response=await agentChat(input,async(url,init)=>{calls.push(url);assert.equal(url,chosen.url);assert.equal(init.headers.Authorization,undefined);assert.equal(init.redirect,'error');assert.equal(JSON.parse(init.body).model,chosen.model);return Response.json({choices:[{message:{content:'local fixture'}}]});},localEnv);
    assert.equal(response.provider,'lmstudio/local-model');assert.equal(calls.length,1);
    await assert.rejects(agentChat(input,async(url)=>{assert.equal(url,chosen.url);throw Error('offline');},localEnv));
    setConnectedProvidersForTest([{...chosen,model:'other-local',envKey:'JACO_SYNTHETIC_UNSET_LOCAL_KEY'}]);writePlannerChoice(file,{provider:chosen.name,model:'other-local'},'operator');
    await assert.rejects(agentChat(input,async()=>assert.fail('missing configured key must not dispatch'),localEnv),/KEY_MISSING/);
  }finally{setConnectedProvidersForTest([]);clearPlannerChoice(file);}
});

test('registered but offline local provider is not ready; live catalog permits only reported models',async()=>{
  const {registryPlannerEndpoint,registryLocalPlannerStatus,plannerChoices}=await import('../../agents/lib/planner-choice.mjs');
  const p={id:'ollama',baseUrl:'http://127.0.0.1:11434/v1',defaultModel:'gemma3:4b',apiKeyEnv:'OPTIONAL_LOCAL_KEY',credentialConfigured:false};
  const endpoint=registryPlannerEndpoint(p);
  const offline=registryLocalPlannerStatus(p,endpoint,{ok:false,error:'ECONNREFUSED'});assert.equal(offline.unavailableReason,'LOCAL_ENDPOINT_UNREACHABLE');
  assert.equal(registryLocalPlannerStatus(p,endpoint,null).unavailableReason,'LOCAL_ENDPOINT_UNREACHABLE');
  assert.equal(registryLocalPlannerStatus(p,endpoint,{ok:true,models:['whisper-v3','text-embedding-model']}).unavailableReason,'LOCAL_MODEL_NOT_LISTED');
  const ready=registryLocalPlannerStatus(p,endpoint,{ok:true,models:['qwen3:4b-instruct-2507-q4_K_M','whisper-v3']});
  assert.equal(ready.unavailableReason,null); assert.deepEqual(ready.models,['qwen3:4b-instruct-2507-q4_K_M']);
  const choices=plannerChoices({}, {ollama:{...endpoint,paid:false,keyEnv:endpoint.envKey,models:ready.models}});
  assert.deepEqual(choices.ollama.models,ready.models);assert.equal(choices.ollama.keyEnv,null);assert.equal(choices.ollama.paid,false);
  const bonsai={id:'lmstudio',baseUrl:'http://127.0.0.1:1234/v1',defaultModel:'local-model',apiKeyEnv:'LMSTUDIO_API_KEY',credentialConfigured:false};
  const lm=registryPlannerEndpoint(bonsai);assert.equal(registryLocalPlannerStatus(bonsai,lm,{ok:false}).unavailableReason,'LOCAL_ENDPOINT_UNREACHABLE');
  const alias=registryLocalPlannerStatus(bonsai,lm,{ok:true,models:['C:\\models\\Bonsai.gguf']});assert.deepEqual(alias,{models:['local-model'],unavailableReason:null});
  assert.equal(registryLocalPlannerStatus({id:'remote'}, {local:false}, {ok:false}),null);
});
