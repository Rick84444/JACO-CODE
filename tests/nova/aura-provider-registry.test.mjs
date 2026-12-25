import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProviderRegistry } from '../../runtime/src/server/connected/providerRegistry.mjs';

test('ProviderRegistry exposes canonical llama.cpp/Bonsai provider from runtime env',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-provider-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const registry=new ProviderRegistry(dir,{
    JACO_LLAMACPP_URL:'http://127.0.0.1:9380/v1',
    JACO_LLAMACPP_MODEL:'/home/test/models/Bonsai-27B-Q1_0.gguf',
  });
  const provider=registry.list().find(item=>item.id==='llamacpp');
  assert.ok(provider);
  assert.equal(provider.baseUrl,'http://127.0.0.1:9380/v1');
  assert.equal(provider.defaultModel,'Bonsai-27B-Q1_0.gguf');
  assert.equal(provider.apiKeyEnv,null);
  assert.equal(provider.credentialConfigured,false);
});

test('ProviderRegistry does not invent llama.cpp when runtime env does not declare it',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-provider-none-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const registry=new ProviderRegistry(dir,{});
  assert.equal(registry.list().some(item=>item.id==='llamacpp'),false);
});

test('Aura registers the same configured LiteRT model as SEER and refreshes stale saved settings', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-litert-provider-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { JACO_LITERT_URL: 'http://127.0.0.1:9379/', JACO_LITERT_MODEL: 'gemma4-e2b' };
  const first = new ProviderRegistry(dir, env);
  const provider = first.list().find(item => item.id === 'litert');
  assert.equal(provider.baseUrl, 'http://127.0.0.1:9379/v1');
  assert.equal(provider.defaultModel, 'gemma4-e2b');
  assert.equal(provider.apiKeyEnv, null);
  first.register({ id: 'litert', baseUrl: 'http://127.0.0.1:9000/v1', defaultModel: 'stale-model' });
  const restarted = new ProviderRegistry(dir, env).list().find(item => item.id === 'litert');
  assert.equal(restarted.baseUrl, provider.baseUrl);
  assert.equal(restarted.defaultModel, 'gemma4-e2b');
});

test('Aura does not invent a LiteRT model ID when SEER will discover the registry', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-litert-auto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const registry = new ProviderRegistry(dir, { JACO_LITERT_URL: 'http://127.0.0.1:9379/v1' });
  assert.equal(registry.list().find(item => item.id === 'litert').defaultModel, '');
});


test('Anthropic OpenAI-compat chat omits invalid low temperature', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-anthropic-provider-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const registry = new ProviderRegistry(dir, { JACO_STATE_DIR: dir, ANTHROPIC_API_KEY: 'sk-ant-test' });
  const realFetch = globalThis.fetch;
  let seenBody = null;
  globalThis.fetch = async (href, init = {}) => {
    seenBody = JSON.parse(String(init.body || '{}'));
    return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'claude-opus-5-5', choices: [{ message: { content: 'OK' } }] }) };
  };
  try {
    const result = await registry.chat({ providerId: 'anthropic', model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(result.content, 'OK');
    assert.equal(Object.hasOwn(seenBody, 'temperature'), false, 'Claude compatibility request must not send temperature 0.2');
  } finally { globalThis.fetch = realFetch; }
});

test('scan discovers credentials added after startup without making inference calls', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-provider-refresh-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { JACO_STATE_DIR: dir };
  const registry = new ProviderRegistry(dir, env);
  assert.equal(registry.list().some(p => p.id === 'groq'), false);
  const { SecretStore } = await import('../../agents/lib/secret-store.mjs');
  new SecretStore({ env }).set('GROQ_API_KEY', 'test-only-credential');
  const probed = [];
  registry.probe = async id => { probed.push(id); return { ok: false, status: 401 }; };
  const result = await registry.scan();
  assert.ok(probed.includes('groq'));
  assert.equal(result.find(p => p.id === 'groq').state, 'KEY_REJECTED');
  assert.equal(JSON.stringify(result).includes('test-only-credential'), false);
});

test('Aura uses the llama-server advertised alias for a Windows Bonsai GGUF instead of the file name', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-llamacpp-alias-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const registry = new ProviderRegistry(dir, {
    JACO_LLAMACPP_URL: 'http://127.0.0.1:8081/v1',
    JACO_LLAMACPP_MODEL: 'C:\\Users\\operator\\Bonsai9B-Test\\models\\Ternary-Bonsai-2-9B-PQ2_0.gguf',
    JACO_LLAMACPP_MODEL_ALIAS: 'bonsai-9b',
  });
  const provider = registry.list().find(p => p.id === 'llamacpp');
  assert.equal(provider.baseUrl, 'http://127.0.0.1:8081/v1');
  assert.equal(provider.defaultModel, 'bonsai-9b');
  assert.equal(provider.apiKeyEnv, null);
});

test('discovery and registry preserve every advertised ID beyond the old 100 and 200 limits', async t=>{
  const {discoverProvider}=await import('../../runtime/src/server/connected/providerDiscovery.mjs');
  const http=await import('node:http');
  const ids=Array.from({length:350},(_,i)=>'model-'+i);
  const dispatched=[];
  const srv=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.method==='GET'){res.end(JSON.stringify({data:ids.map(id=>({id}))}));return;}
    assert.equal(req.url,'/v1/chat/completions');let body='';for await(const chunk of req)body+=chunk;
    const {model}=JSON.parse(body);dispatched.push(model);res.end(JSON.stringify({model,choices:[{message:{content:'fixture-answer'}}]}));
  });
  await new Promise(resolve=>srv.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>srv.close(resolve)));
  const base='http://127.0.0.1:'+srv.address().port+'/v1';
  const d=await discoverProvider(base,{env:{}});
  assert.equal(d.state,'READY');assert.deepEqual(d.models,ids);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-full-catalog-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const r=new ProviderRegistry(dir,{JACO_STATE_DIR:dir});r.register({id:'catalog-test',baseUrl:base});
  assert.deepEqual((await r.probe('catalog-test')).models,ids);
  const probe=r.probe.bind(r);r.probe=(id,...args)=>id==='catalog-test'?probe(id,...args):Promise.resolve({ok:false,status:404,models:[]});
  assert.deepEqual((await r.scan()).find(p=>p.id==='catalog-test').modelIds,ids);
  const selected=await r.chat({providerId:'catalog-test',model:ids.at(-1),messages:[{role:'user',content:'synthetic test'}]});
  assert.equal(selected.model,ids.at(-1));assert.deepEqual(dispatched,[ids.at(-1)]);
});

test('Anthropic discovery and registry read all pages using only the original endpoint and key',async t=>{
  const {discoverProvider,identifyKey}=await import('../../runtime/src/server/connected/providerDiscovery.mjs');
  const calls=[];
  const old=globalThis.fetch;
  globalThis.fetch=async(href,init)=>{
    const url=new URL(href);
    if(url.hostname!=='api.anthropic.com') return new Response('{}',{status:404});
    assert.equal(url.pathname,'/v1/models');assert.equal(init.redirect,'error');
    assert.equal(init.headers['x-api-key'],'sk-ant-fixture-catalog');
    calls.push(url.searchParams.get('after_id'));
    if(!url.searchParams.has('after_id'))return new Response(JSON.stringify({data:[{id:'one'}],has_more:true,last_id:'one'}));
    assert.equal(url.searchParams.get('after_id'),'one');
    return new Response(JSON.stringify({data:[{id:'one'},{id:'two'}],has_more:false}));
  };
  t.after(()=>{globalThis.fetch=old});
  const env={ANTHROPIC_API_KEY:'sk-ant-fixture-catalog'};
  const d=await discoverProvider('anthropic.com',{env});
  assert.deepEqual(d.models,['one','two']); assert.equal(d.evidence.length,2);
  assert.equal(JSON.stringify(d).includes(env.ANTHROPIC_API_KEY),false);
  assert.deepEqual((await identifyKey(env.ANTHROPIC_API_KEY,{provider:'anthropic'})).models,['one','two']);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-page-catalog-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const r=new ProviderRegistry(dir,{JACO_STATE_DIR:dir,...env});
  assert.deepEqual((await r.probe('anthropic')).models,['one','two']);
  assert.deepEqual(calls,[null,'one',null,'one',null,'one']);
});

test('incomplete or excessive model catalogs never become successful partial observations',async()=>{
  const {readProviderModels}=await import('../../runtime/src/server/connected/providerModelList.mjs');
  let calls=0;
  let result=await readProviderModels('https://api.anthropic.com/v1/models',{
    fetchImpl:async(href)=>{calls++;assert.equal(new URL(href).hostname,'api.anthropic.com');return new Response(JSON.stringify({data:[{id:'one'}],has_more:true,last_id:'one'}));}
  });
  assert.equal(result.error,'PROVIDER_MODEL_CATALOG_CURSOR_LOOP');assert.deepEqual(result.models,[]);assert.equal(calls,2);
  result=await readProviderModels('https://fixture.invalid/v1/models',{fetchImpl:async()=>new Response(JSON.stringify({data:[{id:'one'}],next:'https://evil.invalid'}))});
  assert.equal(result.error,'PROVIDER_MODEL_CATALOG_INCOMPLETE');assert.deepEqual(result.models,[]);
  result=await readProviderModels('https://fixture.invalid/v1/models',{fetchImpl:async()=>new Response(JSON.stringify({data:Array.from({length:10001},(_,i)=>({id:'model-'+i}))}))});
  assert.equal(result.error,'PROVIDER_MODEL_CATALOG_LIMIT');assert.deepEqual(result.models,[]);
  result=await readProviderModels('https://fixture.invalid/v1/models',{fetchImpl:async()=>new Response('x'.repeat(8*1024*1024+1))});
  assert.equal(result.error,'PROVIDER_MODEL_CATALOG_LIMIT');
});
