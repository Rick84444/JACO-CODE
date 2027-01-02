// SEER plans with the model the operator chose in Aura. A paid choice goes through the runtime's Continuum
// reservation (the real budgetedNovaOllamaCall, with the runtime and the provider faked at the HTTP level).
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAuraPlanner, invokeAuraPlanner, seerModelEndpointAllowed, callSeerGovernorProvider } from '../src/seer-model-provider.mjs';

const RUNTIME = 'http://runtime.test';
const GEMINI = { name: 'gemini', url: 'https://gemini.test/v1beta/openai/chat/completions', envKey: 'GEMINI_API_KEY', model: 'models/gemini-2.5-flash', local: false };
const choice = (provider = 'gemini', model = 'models/gemini-2.5-flash', by = 'operator') => () => ({ provider, model, by });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// A fake network: the runtime's planner-providers list and cost routes, and one provider endpoint.
function network({ reserve = { success: true, reservationId: 'r1' }, answer = 'plan' } = {}) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), body, headers: init.headers || {} });
    if (String(url).endsWith('/api/connected/nova/planner-providers')) return json({ providers: [GEMINI, { name: 'ollama', url: 'http://127.0.0.1:11434/v1/chat/completions', envKey: 'OLLAMA_API_KEY', model: 'gemma3:4b', local: true }] });
    if (String(url).endsWith('/api/nova/ollama-cost/reserve')) return reserve.success ? json(reserve) : json(reserve, 403);
    if (String(url).endsWith('/api/nova/ollama-cost/settle')) return json({ success: true, costUsd: 0.001 });
    if (String(url).endsWith('/api/nova/ollama-cost/release') || String(url).endsWith('/api/nova/ollama-cost/unknown')) return json({ success: true });
    return json({ choices: [{ message: { content: answer }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  };
  return { calls, fetchFn };
}

test('Aura operator choice resolves to the connected provider despite a stale primary; non-operator choices do not', async () => {
  const { fetchFn } = network();
  const resolved = await resolveAuraPlanner({ env: {}, fetchFn, runtimeUrl: RUNTIME, cacheMs: 0, readChoice: choice() });
  assert.deepEqual(resolved, { ...GEMINI, source: 'aura-choice' });
  assert.deepEqual(await resolveAuraPlanner({ env: { JACO_PRIMARY_PROVIDER: 'deepseek' }, fetchFn, runtimeUrl: RUNTIME, cacheMs: 0, readChoice: choice() }), { ...GEMINI, source: 'aura-choice' });
  assert.equal(await resolveAuraPlanner({ env: {}, fetchFn, runtimeUrl: RUNTIME, cacheMs: 0, readChoice: choice('groq', 'openai/gpt-oss-20b', 'aura') }), null);
  const local = await resolveAuraPlanner({ env: {}, fetchFn, runtimeUrl: RUNTIME, cacheMs: 0, readChoice: choice('ollama', 'gemma3:4b') });
  assert.equal(local.local, true);
  assert.equal(local.envKey, null);
});

test('a paid Aura choice is reserved in Continuum, called with its key and settled with real usage', async () => {
  const { calls, fetchFn } = network({ answer: '{"plan":1}' });
  const result = await invokeAuraPlanner(GEMINI, { system: 's', user: 'u', max_tokens: 8192, temperature: 0.2 }, {
    env: { JACO_ALLOW_PAID_MODELS: '1' }, fetchFn, runtimeUrl: RUNTIME, credentialFn: () => 'gemini-key' });
  assert.equal(result.ok, true);
  assert.equal(result.text, '{"plan":1}');
  assert.deepEqual(calls.map(c => new URL(c.url).pathname), ['/api/nova/ollama-cost/reserve', '/v1beta/openai/chat/completions', '/api/nova/ollama-cost/settle']);
  assert.equal(calls[0].body.providerId, 'gemini');
  assert.equal(calls[0].body.maxTokens, 8192);
  assert.equal(calls[1].headers.Authorization, 'Bearer gemini-key');
  assert.deepEqual(calls[2].body.usage, { prompt_tokens: 10, completion_tokens: 5 });
});

test('a refused reservation (ceiling reached) makes no provider call and reports the runtime reason', async () => {
  const { calls, fetchFn } = network({ reserve: { success: false, error: 'DAILY_BUDGET_LIMIT' } });
  const failures = [];
  const result = await invokeAuraPlanner(GEMINI, { system: 's', user: 'u', max_tokens: 100 }, {
    env: { JACO_ALLOW_PAID_MODELS: '1' }, fetchFn, runtimeUrl: RUNTIME, credentialFn: () => 'gemini-key', onFailure: f => failures.push(f) });
  assert.equal(result, null);
  assert.deepEqual(calls.map(c => new URL(c.url).pathname), ['/api/nova/ollama-cost/reserve']);
  assert.ok(failures.some(f => f.code === 'DAILY_BUDGET_LIMIT'), JSON.stringify(failures));
});

test('JACO_ALLOW_PAID_MODELS=0 or a missing key stops a paid choice before any reservation; a local choice is never reserved', async () => {
  const { calls, fetchFn } = network();
  const failures = [];
  assert.equal(await invokeAuraPlanner(GEMINI, { system: 's', user: 'u', max_tokens: 100 }, { env: { JACO_ALLOW_PAID_MODELS: '0' }, fetchFn, runtimeUrl: RUNTIME, credentialFn: () => 'k', onFailure: f => failures.push(f.code) }), null);
  assert.equal(await invokeAuraPlanner(GEMINI, { system: 's', user: 'u', max_tokens: 100 }, { env: { JACO_ALLOW_PAID_MODELS: '1' }, fetchFn, runtimeUrl: RUNTIME, credentialFn: () => '', onFailure: f => failures.push(f.code) }), null);
  assert.deepEqual(failures, ['PAID_PROVIDER_DISABLED', 'PROVIDER_KEY_MISSING']);
  assert.equal(calls.length, 0);
  const local = await invokeAuraPlanner({ name: 'ollama', url: 'http://127.0.0.1:11434/v1/chat/completions', model: 'gemma3:4b', local: true, envKey: null },
    { system: 's', user: 'u', max_tokens: 100 }, { env: {}, fetchFn, runtimeUrl: RUNTIME });
  assert.equal(local.ok, true);
  // Provider-neutral: the call reaches the provider's own endpoint and the reply is mapped back. The wire
  // format (OpenAI-compatible or a provider's native route) is an adapter detail, not part of this contract.
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).host, '127.0.0.1:11434');
});

test('SEER fails closed on missing paid opt-in, even if Aura has saved Gemini', async () => {
  const { calls, fetchFn } = network();
  const failures = [];
  const result = await invokeAuraPlanner(GEMINI, { system:'s', user:'u', max_tokens:100 }, {
    env:{}, fetchFn, runtimeUrl:RUNTIME,
    credentialFn:()=> 'key',
    onFailure:f=>failures.push(f.code),
  });
  assert.equal(result,null);
  assert.deepEqual(failures,['PAID_PROVIDER_DISABLED']);
  assert.equal(calls.length,0);
});

test('even the legacy primary-cloud governor path reserves through Continuum', async () => {
  const { calls, fetchFn } = network({ answer:'{"plan":true}' });
  const env = {
    JACO_CLOUD_PLANNER:'1', JACO_ALLOW_PAID_MODELS:'1',
    JACO_PRIMARY_PROVIDER:'gemini', JACO_RUNTIME_URL:RUNTIME,
    GEMINI_API_KEY:'private-fixture-key', GATEWAY_TOKEN:'fixture-gateway',
  };
  const r = await callSeerGovernorProvider({ system:'s', user:'u', max_tokens:200 }, {
    providers:[GEMINI], env, fetchFn,
    fallback: async()=>{throw Error('primary should have succeeded');},
  });
  assert.equal(r.ok,true);
  assert.deepEqual(calls.map(c=>new URL(c.url).pathname),[
    '/api/nova/ollama-cost/reserve','/v1beta/openai/chat/completions','/api/nova/ollama-cost/settle'
  ]);
});

test('untrusted model URL cannot skip reservation by self-declaring local', async () => {
  assert.equal(seerModelEndpointAllowed('https://gemini.test/v1beta/openai/chat/completions',false),true);
  assert.equal(seerModelEndpointAllowed('http://127.0.0.1:11434/v1/chat/completions',true),true);
  assert.equal(seerModelEndpointAllowed('http://external.example/v1/chat/completions',true),false);
  assert.equal(seerModelEndpointAllowed('http://external.example/v1/chat/completions',false),false);
  assert.equal(seerModelEndpointAllowed('https://username:password@gemini.test/v1/chat/completions',false),false);
  const { calls, fetchFn } = network();
  const failures=[];
  const result=await invokeAuraPlanner({
    name:'ollama',local:true,model:'gemma3:4b',url:'http://external.example/v1/chat/completions'
  },{system:'test',user:'test',max_tokens:100},{
    env:{},runtimeUrl:RUNTIME,fetchFn,onFailure:f=>failures.push(f.code),
  });
  assert.equal(result,null);
  assert.deepEqual(failures,['PROVIDER_ENDPOINT_UNTRUSTED']);
  assert.equal(calls.length,0);
});

// Review P1 on #94: gpt-oss:120b-cloud is served at localhost by the Ollama daemon but inferred and billed in
// the cloud. As a "local" choice it skipped the Continuum reservation and JACO_ALLOW_PAID_MODELS=0.
test('an Ollama cloud-relayed model is refused even at localhost, with paid models on or off', async () => {
  const { calls, fetchFn } = network();
  const failures = [];
  for (const env of [{ JACO_ALLOW_PAID_MODELS: '0' }, { JACO_ALLOW_PAID_MODELS: '1' }]) {
    for (const model of ['gpt-oss:120b-cloud', 'qwen3-coder:480b-cloud', 'deepseek-v3.1:671b:cloud']) {
      const result = await invokeAuraPlanner({ name: 'ollama', url: 'http://127.0.0.1:11434/v1/chat/completions', model, local: true, envKey: null },
        { system: 's', user: 'u', image: 'data:image/png;base64,AA', max_tokens: 100 }, { env, fetchFn, runtimeUrl: RUNTIME, onFailure: f => failures.push(f.code) });
      assert.equal(result, null);
    }
  }
  assert.equal(calls.length, 0, 'no provider call and no reservation');
  assert.deepEqual([...new Set(failures)], ['OLLAMA_CLOUD_RELAY_NOT_RESERVABLE']);
});

// Review P2 on #94: a connected HTTPS server registered without a credential requirement was always refused
// as PROVIDER_KEY_MISSING. It now runs under the same paid gate and reservation, without an Authorization header.
test('a keyless connected HTTPS provider is reserved and called without a key; it still needs the paid opt-in', async () => {
  const KEYLESS = { name: 'team-llm', url: 'https://llm.team.test/v1/chat/completions', envKey: null, model: 'qwen3:32b', local: false };
  const off = network();
  const failures = [];
  assert.equal(await invokeAuraPlanner(KEYLESS, { system: 's', user: 'u', max_tokens: 100 }, { env: {}, fetchFn: off.fetchFn, runtimeUrl: RUNTIME, onFailure: f => failures.push(f.code) }), null);
  assert.deepEqual(failures, ['PAID_PROVIDER_DISABLED']);
  assert.equal(off.calls.length, 0);
  const { calls, fetchFn } = network({ answer: 'ok' });
  const result = await invokeAuraPlanner(KEYLESS, { system: 's', user: 'u', max_tokens: 100 }, {
    env: { JACO_ALLOW_PAID_MODELS: '1' }, fetchFn, runtimeUrl: RUNTIME, credentialFn: () => assert.fail('no credential lookup for a keyless provider') });
  assert.equal(result.ok, true);
  assert.deepEqual(calls.map(c => new URL(c.url).pathname), ['/api/nova/ollama-cost/reserve', '/v1/chat/completions', '/api/nova/ollama-cost/settle']);
  assert.equal(calls[1].headers.Authorization, undefined);
  // Locality is still decided by the endpoint: plain HTTP off loopback stays refused.
  assert.equal(seerModelEndpointAllowed('http://192.168.1.20:8080/v1/chat/completions', false), false);
});

test('unified Aura operator choice wins even when a stale environment primary exists', async()=>{
  const { fetchFn }=network();
  const provider=await resolveAuraPlanner({
    env:{JACO_PRIMARY_PROVIDER:'ollama',JACO_AURA_UNIFIED_RUNTIME:'1'},
    fetchFn,runtimeUrl:RUNTIME,cacheMs:0,readChoice:choice()
  });
  assert.equal(provider?.name,'gemini');
  assert.equal(provider?.model,'models/gemini-2.5-flash');
});

test('Aura immediately refreshes the provider registry on a new selected model', async()=>{
  let count=0, selected='fixture-a';
  const fetchFn=async()=>{
    count++;
    return json({providers:[{
      name:selected,url:'https://models.example/v1/chat/completions',
      model:'test-model',local:false,envKey:'EXAMPLE_API_KEY'
    }]});
  };
  const runtimeUrl='http://separate-provider-cache-fixture';
  const a=await resolveAuraPlanner({
    env:{JACO_AURA_UNIFIED_RUNTIME:'1'},fetchFn,runtimeUrl,cacheMs:60000,
    readChoice:()=>({provider:'fixture-a',model:'test-model',by:'operator'})
  });
  assert.equal(a?.name,'fixture-a');
  selected='fixture-b';
  const b=await resolveAuraPlanner({
    env:{JACO_AURA_UNIFIED_RUNTIME:'1'},fetchFn,runtimeUrl,cacheMs:60000,
    readChoice:()=>({provider:'fixture-b',model:'test-model',by:'operator'})
  });
  assert.equal(b?.name,'fixture-b');
  assert.equal(count,2,'saved operator choice must invalidate previous provider cache');
});

test('unified Aura delegates admission to Core despite absent or stale worker paid flag', async () => {
  for (const staleFlag of [undefined, '0']) {
    const {calls,fetchFn}=network({answer:'AURA_ROUTE_OK'});
    const result=await invokeAuraPlanner(GEMINI,{system:'s',user:'u',max_tokens:32},{
      env:{JACO_AURA_UNIFIED_RUNTIME:'1',...(staleFlag===undefined?{}:{JACO_ALLOW_PAID_MODELS:staleFlag})},
      runtimeUrl:RUNTIME,fetchFn,credentialFn:()=> 'fixture-key'
    });
    assert.equal(result?.ok,true);
    assert.equal(result.text,'AURA_ROUTE_OK');
    assert.deepEqual(calls.map(c=>new URL(c.url).pathname),[
      '/api/nova/ollama-cost/reserve','/v1beta/openai/chat/completions','/api/nova/ollama-cost/settle'
    ]);
  }
});

test('unified Aura cannot override Core denial or send without a credential', async () => {
  for (const code of ['CLOUD_DISABLED_BY_POLICY','DAILY_BUDGET_LIMIT','MODEL_PRICING_REQUIRED']) {
    const {calls,fetchFn}=network({reserve:{success:false,error:code}}), failures=[];
    const result=await invokeAuraPlanner(GEMINI,{system:'s',user:'u',max_tokens:32},{
      env:{JACO_AURA_UNIFIED_RUNTIME:'1'},runtimeUrl:RUNTIME,fetchFn,credentialFn:()=> 'fixture-key',
      onFailure:f=>failures.push(f.code)
    });
    assert.equal(result,null);
    assert.deepEqual(calls.map(c=>new URL(c.url).pathname),['/api/nova/ollama-cost/reserve']);
    assert.ok(failures.includes(code));
  }
  const {calls,fetchFn}=network(), failures=[];
  assert.equal(await invokeAuraPlanner(GEMINI,{system:'s',user:'u',max_tokens:32},{
    env:{JACO_AURA_UNIFIED_RUNTIME:'1'},runtimeUrl:RUNTIME,fetchFn,credentialFn:()=>'',onFailure:f=>failures.push(f.code)
  }),null);
  assert.deepEqual(failures,['PROVIDER_KEY_MISSING']);
  assert.equal(calls.length,0);
});

test('unified Aura transport failure remains unknown and never falls back to another model', async () => {
  const calls=[],failures=[];
  const fetchFn=async(url,init={})=>{
    calls.push(String(url));
    if(String(url).endsWith('/reserve'))return json({success:true,reservationId:'transport-1'});
    if(String(url).endsWith('/unknown'))return json({success:true});
    throw new Error('fixture transport loss');
  };
  const result=await invokeAuraPlanner(GEMINI,{system:'s',user:'u',max_tokens:32},{
    env:{JACO_AURA_UNIFIED_RUNTIME:'1',JACO_ALLOW_PAID_MODELS:'0'},runtimeUrl:RUNTIME,fetchFn,
    credentialFn:()=> 'fixture-key',onFailure:f=>failures.push(f.code)
  });
  assert.equal(result,null);
  assert.deepEqual(calls.map(c=>new URL(c).pathname),[
    '/api/nova/ollama-cost/reserve','/v1beta/openai/chat/completions','/api/nova/ollama-cost/unknown'
  ]);
  assert.ok(failures.includes('PROVIDER_REQUEST_FAILED'));
});

test('governor never invokes a legacy primary for explicit Aura choice or unified mode without choice', async () => {
  for (const [extra, selected] of [ [{}, choice()()], [{JACO_AURA_UNIFIED_RUNTIME:'1'},null], [{JACO_SEER_PROVIDER_PREFERENCE:'aura'},null] ]) {
    const {calls,fetchFn}=network();
    let routed=0;
    const result=await callSeerGovernorProvider({system:'s',user:'u',max_tokens:100},{
      providers:[GEMINI],env:{JACO_CLOUD_PLANNER:'1',JACO_ALLOW_PAID_MODELS:'1',JACO_PRIMARY_PROVIDER:'gemini',GEMINI_API_KEY:'fixture',...extra},
      fetchFn,readChoice:()=>selected,fallback:async(args)=>{routed++;assert.equal(args.purpose,'planner');return {ok:false,error:'AURA_PROVIDER_CHOICE_REQUIRED'};}
    });
    assert.equal(routed,1);assert.equal(calls.length,0);assert.equal(result.ok,false);
  }
});

test('registry loopback authentication is exact and cannot classify a lookalike or remote server as free', async()=>{
  const {registryPlannerEndpoint}=await import('../../agents/lib/planner-choice.mjs');
  for(const baseUrl of ['http://127.0.0.1:1234/v1','http://localhost:1234/v1','http://[::1]:1234/v1']){const r=registryPlannerEndpoint({baseUrl,apiKeyEnv:'LMSTUDIO_API_KEY',credentialConfigured:false});assert.equal(r.local,true);assert.equal(r.envKey,null);assert.equal(r.authRequired,false);}
  assert.equal(registryPlannerEndpoint({baseUrl:'http://localhost.evil.test/v1'}),null);assert.equal(registryPlannerEndpoint({baseUrl:'http://127.0.0.1.evil.test/v1'}),null);
  const remote=registryPlannerEndpoint({baseUrl:'https://localhost.evil.test/v1',apiKeyEnv:'REMOTE_KEY',credentialConfigured:false});assert.equal(remote.local,false);assert.equal(remote.envKey,'REMOTE_KEY');
  const local=registryPlannerEndpoint({baseUrl:'http://127.0.0.1:1234/v1',apiKeyEnv:'LOCAL_KEY',credentialConfigured:true});assert.equal(local.envKey,'LOCAL_KEY');assert.equal(local.authRequired,true);
  const calls=[];const provider={name:'lmstudio',model:'local-model',...local};const fetchFn=async(url,init)=>{calls.push({url,headers:init.headers});return json({choices:[{message:{content:'ok'}}]});};
  const args={system:'s',user:'u'};assert.equal(await invokeAuraPlanner(provider,args,{env:{},fetchFn,credentialFn:()=>null}),null);assert.equal(calls.length,0);
  assert.equal((await invokeAuraPlanner(provider,args,{env:{JACO_ALLOW_PAID_MODELS:'0'},fetchFn,credentialFn:()=> 'synthetic-key'})).text,'ok');assert.equal(calls[0].headers.Authorization,'Bearer synthetic-key');
});
