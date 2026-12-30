import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auraChatViaSeer, buildAuraSeerPrompts, AURA_CANONICAL_OBJECTIVE, renderAuraToolTranscript, summarizeAuraModelCosts, briefToolDescription } from '../../agents/lib/aura-seer-chat.mjs';
import { seerCompletion, seerCompletionResult } from '../../agents/lib/seer-client.mjs';

const root=process.cwd();
const TOKEN='test-token-12345678901234567890';

test('Aura is told to inspect the live MCP catalog before describing its tools',()=>{
  const {system}=buildAuraSeerPrompts({message:'Vilka verktyg har du?',chatMode:'manual',compactRules:true,toolCatalog:'- mcp_catalog: live tools'});
  assert.match(system,/call mcp_catalog/i);
  assert.match(system,/connected MCP tools/i);
});

test('Aura action mode is told to use the guarded MCP bridge for an active goal',()=>{
  const {system}=buildAuraSeerPrompts({message:'Genomför målet',chatMode:'action',toolCatalog:'- mcp_tool: guarded live MCP call'});
  assert.match(system,/In ACTION mode, use mcp_tool/);
  assert.match(system,/server access policy/);
});

function withEnv(values, fn){
  const before={};
  for(const [key,value] of Object.entries(values)){
    before[key]=process.env[key];
    if(value===undefined) delete process.env[key];
    else process.env[key]=value;
  }
  return Promise.resolve()
    .then(fn)
    .finally(()=>{
      for(const [key,value] of Object.entries(before)){
        if(value===undefined) delete process.env[key];
        else process.env[key]=value;
      }
    });
}

test('Aura chat bridge sends bounded conversation context through the JACO planning runtime', async()=>{
  await withEnv({JACO_GATEWAY_TOKEN:TOKEN,SEER_URL:'http://127.0.0.1:2997'}, async()=>{
    let seenUrl='', seenHeaders, seenBody;
    const out=await auraChatViaSeer({
      message:'Hej Aura',
      activeFilePath:'src/server.ts',
      targetSubAgent:'nova',
      persona:'architectural',
      messagesHistory:[
        {role:'user',parts:[{text:'Tidigare fråga'}]},
        {role:'model',parts:[{text:'Tidigare svar'}]},
      ],
      ragContext:'Verifierad projektanteckning: SEER äger strategi.',
    }, async(url,opts)=>{
      seenUrl=String(url);seenHeaders=opts.headers;seenBody=JSON.parse(opts.body);
      return {ok:true,status:200,async json(){return {ok:true,text:'Hej från Gemma',provider:'litert',model:'gemma4-e4b',local:true};}};
    });
    assert.equal(seenUrl,'http://127.0.0.1:2997/cortex/brain');
    assert.equal(seenHeaders.Authorization,`Bearer ${TOKEN}`);
    // Aura brings live state itself; SEER's memory block is kept small so a CPU model answers in time.
    assert.equal(seenBody.memory_chars,1500);
    assert.match(seenBody.system,/Aura/);
    assert.match(seenBody.system,/CANONICAL_OBJECTIVE/);
    assert.match(seenBody.system,new RegExp(AURA_CANONICAL_OBJECTIVE.slice(0,40)));
    assert.doesNotMatch(seenBody.system,/<think>|chain-of-thought/i);
    assert.match(seenBody.user,/Tidigare fråga/);
    assert.match(seenBody.user,/ACTIVE_FILE: src\/server\.ts/);
    assert.match(seenBody.user,/WORKSPACE_AND_TOOL_CONTEXT/);
    assert.match(seenBody.user,/SEER äger strategi/);
    assert.equal(out.reply,'Hej från Gemma');
    assert.equal(out.provider,'litert');
    assert.equal(out.model,'gemma4-e4b');
    assert.equal(out.local,true);
    assert.equal(out.modelUsed,'litert/gemma4-e4b');
    assert.equal(out.objective,AURA_CANONICAL_OBJECTIVE);
    assert.deepEqual(out.subAgentDispatches,[]);
  });
});

test('SEER client keeps text-only compatibility while exposing truthful metadata', async()=>{
  await withEnv({JACO_GATEWAY_TOKEN:TOKEN}, async()=>{
    const fake=async()=>({ok:true,status:200,async json(){return {ok:true,text:' answer ',provider:'ollama',model:'qwen',local:true};}});
    const result=await seerCompletionResult({system:'s',user:'u'},fake);
    assert.equal(result.text,'answer');
    assert.equal(result.provider,'ollama');
    assert.equal(await seerCompletion({system:'s',user:'u'},fake),'answer');
  });
});

test('Aura exposes one active chat surface and routes it through JACO',()=>{
  const server=fs.readFileSync(path.join(root,'runtime/server.ts'),'utf8');
  const app=fs.readFileSync(path.join(root,'runtime/src/App.tsx'),'utf8');
  const panel=fs.readFileSync(path.join(root,'runtime/src/components/AuraChatPanel.tsx'),'utf8');

  assert.match(server,/auraChatViaSeer/);
  assert.doesNotMatch(app,/JacoAgentChatbot/);
  assert.doesNotMatch(app,/FloatingAuraAssistant/);
  assert.doesNotMatch(app,/<AgentConsole/);
  assert.match(app,/<JacoAuraComputeIDE \/>/);
  assert.match(panel,/\/api\/aura\/chat/);
  assert.match(panel,/Starta uppdrag/);
  assert.match(panel,/interactionMode: 'action'/);
  assert.match(panel,/initialAuraRunMode/);
  assert.match(server,/normalizeAuraChatMode/);
  assert.match(server,/cognitiveQuestionToolbox/);
  assert.match(panel,/jaco:aura:prefill/);
});
test('Aura setup guidance requires consent, keeps secrets out of generic tools and separates offers from execution',()=>{
  const {system}=buildAuraSeerPrompts({message:'Hjälp mig koppla upp JACO'});
  assert.match(system,/\/connect\.html/);
  assert.match(system,/Never read \.env with repo_read, shell/);
  assert.match(system,/outside the model context, chat history/);
  // Operator 2026-11-08: Aura signs in with logins the operator saved; she never sees or asks for a password.
  assert.match(system,/saved under Connections > Sign-ins you can sign in yourself; JACO fills the form and you never see the password/);
  assert.match(system,/Never ask for a password or a key in the chat/);
  assert.match(system,/CAPTCHA and one-time codes are for the operator/);
  assert.match(system,/A question or an offer is not a completed mission/);
  assert.match(system,/start_goal only when the operator has ordered the work/);
  assert.match(system,/Manual\/Planning are always read-only/);
  assert.match(system,/Never promise that a larger model will be faster/);
});

test('Aura structured workspace and selected-tool context survives prompt construction',()=>{
  const {user}=buildAuraSeerPrompts({
    message:'använd verktyget',
    activeFilePath:'src/x.ts',
    targetSubAgent:'Desktop AgentOS',
    ragContext:[
      {source:'src/x.ts',content:'export const x = 42;'},
      {source:'jaco://tool/desktop-observe',content:{kind:'agent',toolName:'desktop-observe',authorityNote:'context only'}},
    ],
  });
  assert.match(user,/export const x = 42/);
  assert.match(user,/desktop-observe/);
  assert.match(user,/REQUESTED_TARGET_TOOL_PROVIDER: Desktop AgentOS/);
  assert.doesNotMatch(user,/\[object Object\]/);
});


test('Aura canonical strategic goal replaces legacy primary goals without PODAR auto-completion',()=>{
  for (const file of [
    path.join(root,'runtime/src/auraEngine.ts'),
  ]) {
    const source=fs.readFileSync(file,'utf8');
    assert.match(source,/AURA_CANONICAL_GOAL_ID = "aura-canonical-objective-v1"/);
    assert.match(source,/Verifiable autonomous IDE surface from goal to receipt/);
    assert.match(source,/legacyIds = new Set\(\["goal-1", "goal-2", "goal-3"\]\)/);
    assert.match(source,/status: "paused"/);
    assert.match(source,/g\.id !== AURA_CANONICAL_GOAL_ID/);
    assert.match(source,/target-host evidence; source\/CI evidence alone is insufficient/);
  }
});


test('SEER client accepts SEER_TOKEN alias without exposing credentials', async()=>{
  await withEnv({JACO_GATEWAY_TOKEN:undefined,GATEWAY_TOKEN:undefined,SEER_TOKEN:TOKEN}, async()=>{
    let auth='';
    const fake=async(_url,opts)=>{
      auth=opts.headers.Authorization;
      return {ok:true,status:200,async json(){return {ok:true,text:'alias-ok',provider:'litert',model:'gemma4-e4b',local:true};}};
    };
    const result=await seerCompletionResult({system:'s',user:'u'},fake);
    assert.equal(auth,`Bearer ${TOKEN}`);
    assert.equal(result.text,'alias-ok');
  });
});

test('Aura chat responses do not embed the full legacy Aura state',()=>{
  const source=fs.readFileSync(path.join(root,'runtime/server.ts'),'utf8');
  const start=source.indexOf('app.post("/api/aura/chat"');
  const end=source.indexOf('\n  app.',start+20);
  assert.ok(start>=0 && end>start);
  const route=source.slice(start,end);
  assert.doesNotMatch(route,/res\.json\(\{ \.\.\.result, auraState \}\)/);
  assert.doesNotMatch(route,/auraState: auraEngineManager\.getState\(\)/);
  assert.doesNotMatch(source,/app\.get\("\/api\/aura\/state"/);
});
test('Aura chat runs a tool call (even when the model repeats the call line) and answers from the receipt', async()=>{
  await withEnv({JACO_GATEWAY_TOKEN:TOKEN,SEER_URL:'http://127.0.0.1:2997'}, async()=>{
    const replies=[
      'TOOL_CALL {"name":"repo_list","args":{"path":"agents/lib"}}TOOL_CALL {"name":"repo_list","args":{"path":"agents/lib"}}',
      'agents/lib innehåller a.mjs och b.mjs.',
    ];
    const prompts=[];
    const seen=[];
    const out=await auraChatViaSeer({
      message:'Vad finns i agents/lib?',
      toolbox:{
        observe:async()=>'{"services":{"seer":"up"}}',
        tools:{repo_list:{description:'list',run:async(args)=>{seen.push(args.path);return 'a.mjs\nb.mjs';}}},
      },
    }, async(_url,opts)=>{
      prompts.push(JSON.parse(opts.body));
      return {ok:true,status:200,async json(){return {ok:true,text:replies.shift(),provider:'ollama',model:'gpt-oss',local:false};}};
    });
    assert.deepEqual(seen,['agents/lib']);
    assert.equal(out.reply,'agents/lib innehåller a.mjs och b.mjs.');
    assert.equal(out.toolReceipts.length,1);
    assert.equal(out.toolReceipts[0].ok,true);
    assert.match(prompts[0].system,/TOOL_CALL/);
    assert.match(prompts[0].user,/OBSERVED_STATE/);
    assert.match(prompts[1].user,/TOOL_RESULT \(ok/);
  });
});

test('Aura chat nudges the model once when it announces a tool instead of calling it', async()=>{
  await withEnv({JACO_GATEWAY_TOKEN:TOKEN,SEER_URL:'http://127.0.0.1:2997'}, async()=>{
    const replies=['We will call mission_list.','TOOL_CALL {"name":"mission_list","args":{}}','Två uppdrag är aktiva.'];
    let calls=0;
    const out=await auraChatViaSeer({
      message:'Vilka uppdrag är aktiva?',
      toolbox:{observe:async()=>'{}',tools:{mission_list:{description:'list',run:async()=>{calls++;return [{id:'m1'},{id:'m2'}];}}}},
    }, async()=>({ok:true,status:200,async json(){return {ok:true,text:replies.shift(),provider:'ollama',model:'gpt-oss',local:false};}}));
    assert.equal(calls,1);
    assert.equal(out.reply,'Två uppdrag är aktiva.');
  });
});

test('operator message survives large prior context and is always the latest prompt content', () => {
  const goal='SVARA PÅ DEN HÄR AKTUELLA FRÅGAN';
  const {user}=buildAuraSeerPrompts({
    message:goal,
    observedState:'old:'.repeat(1200),
    ragContext:'R'.repeat(12000),
    toolTranscript:'T'.repeat(28000),
  });
  assert.ok(user.endsWith('CURRENT_USER_MESSAGE:\n'+goal), 'latest operator message must be at the truncation-safe tail');
  assert.equal(user.match(/TOOL_TRANSCRIPT/g)?.length,1);
  assert.ok(user.indexOf('TOOL_TRANSCRIPT')<user.indexOf('CURRENT_USER_MESSAGE'));
  assert.ok(user.length<28000,'oversized tool history must not be forwarded to the model');
});

test('tool transcript retains recent receipts and bounds each model round', () => {
  const entries=Array.from({length:8},(_,i)=>({
    call:{name:'repo_read',args:{path:'file'+i+'.ts'}},
    ok:true,at:'2026-11-02T12:00:00.000Z',
    text:'header'+i+' '+('X'.repeat(10000))+' ending'+i,
  }));
  const output=renderAuraToolTranscript(entries);
  assert.ok(output.includes('EARLIER_TOOL_OBSERVATIONS (5'));
  assert.ok(output.includes('file0.ts'), 'earlier result keeps a bounded evidence reference');
  assert.ok(output.includes('file7.ts'));
  assert.ok(output.includes('ending7'));
  assert.ok(!output.includes('header0 '+('X'.repeat(10000))), 'original long tool output must not be forwarded');
  assert.ok(output.length<8000,'latest three tool results must not grow the prompt without bound');
});

test('FREE/LOCAL model usage is not misreported as unknown cloud spend', () => {
  assert.equal(summarizeAuraModelCosts([{status:'FREE'}]).costStatus,'FREE');
  assert.equal(summarizeAuraModelCosts([{status:'LOCAL'},{status:'FREE'}]).costStatus,'LOCAL');
  assert.deepEqual(summarizeAuraModelCosts([{status:'FREE'},{status:'SETTLED',usd:0.001}]),{
    costStatus:'SETTLED',costUsd:0.001,modelCalls:2,
  });
  assert.equal(summarizeAuraModelCosts([{status:'SETTLED',usd:0.001},{status:'OUTCOME_UNKNOWN'}]).costStatus,'OUTCOME_UNKNOWN');
  assert.equal(summarizeAuraModelCosts([{status:'FREE'},{status:'unknown'}]).costStatus,'OUTCOME_UNKNOWN');
  assert.equal(summarizeAuraModelCosts([]),null);
});

test('a model cannot execute a thirteenth tool or expose an unexecuted TOOL_CALL as success', async () => {
  const seen=[], executed=[];
  let turns=0;
  const out=await auraChatViaSeer({
    message:'Undersök felet, men hitta inte på vad som körts.',
    complete:async ({user})=>{
      seen.push(user);
      turns++;
      return {provider:'fixture',model:'free-model',local:false,costStatus:'FREE',text:
        'TOOL_CALL '+JSON.stringify({name:'inspect',args:{step:turns}})};
    },
    toolbox:{observe:async()=>'system OK',tools:{inspect:{description:'read-only inspection',run:async ({step})=>{
      executed.push(step);
      return {observed:true,text:'O'.repeat(10000)+'receipt'+step};
    }}}},
  });
  assert.equal(turns,21,'bounded tool loop performs only the final summary inference');
  assert.deepEqual(executed,Array.from({length:20},(_,i)=>i+1));
  assert.equal(out.toolReceipts.length,20);
  assert.match(out.reply,/did not carry out the last proposed call/);
  assert.doesNotMatch(out.reply,/TOOL_CALL/);
  assert.equal(out.providerReceipt.costStatus,'FREE');
  assert.equal(out.providerReceipt.costUsd,0);
  assert.equal(out.providerReceipt.modelCalls,21);
  assert.ok(seen.at(-1).endsWith('CURRENT_USER_MESSAGE:\nUndersök felet, men hitta inte på vad som körts.'));
  assert.ok(seen.at(-1).length<9000,'tool receipts should not create a runaway prompt');
});

test('Aura context grows only for explicitly larger provider budgets and preserves the last instruction', () => {
  const query='Vad gör du nu?';
  const context={ message:query, messagesHistory:Array.from({length:10},()=>({role:'user',content:'prior '.repeat(1500)})),
    ragContext:'R'.repeat(12000), toolTranscript:'T'.repeat(28000), observedState:'S'.repeat(6000) };
  const small=buildAuraSeerPrompts({...context,contextChars:7500});
  const extended=buildAuraSeerPrompts({...context,contextChars:24000});
  assert.ok(small.user.length<=7500);
  assert.ok(extended.user.length<=24000 && extended.user.length>small.user.length);
  assert.ok(small.user.endsWith('CURRENT_USER_MESSAGE:\n'+query));
  assert.ok(extended.user.endsWith('CURRENT_USER_MESSAGE:\n'+query));
  assert.match(small.user,/TOOL_TRANSCRIPT/);
  assert.match(small.user,/RECENT_CONVERSATION/);
  assert.throws(()=>buildAuraSeerPrompts({message:'x'.repeat(10000),contextChars:7500}),/AURA_CHAT_MESSAGE_TOO_LARGE_FOR_CONTEXT/);
});

test('all providers share one concise operating contract; no unsolicited commercial agenda',()=>{
  const args={message:'Bygg vidare på projektet',chatMode:'action',toolCatalog:'- start_goal: registered mission'};
  const full=buildAuraSeerPrompts({...args,compactRules:false}).system;
  const compact=buildAuraSeerPrompts({...args,compactRules:true}).system;
  assert.equal(full,compact);
  assert.ok(Buffer.byteLength(full)<8500,'shared instructions are bounded');
  assert.match(full,/Start the existing durable mission for a clear multi-step work order before exploratory tool loops/);
  assert.match(full,/Report its actual ID and status/);
  assert.match(full,/Reuse recent relevant observations/);
  assert.doesNotMatch(full,/gather what could become an income|weekly routine|End by offering to start the first step/);
});
test('Aura respects the standing mandate, actual review and financial boundaries',()=>{
  const {system}=buildAuraSeerPrompts({message:'Gör detta åt mig.'});
  assert.match(system,/already approved, in-scope publishing, Git operations and external tool writes are executable without another prompt/);
  assert.match(system,/Never bypass provider sign-in, phone, identity or CAPTCHA checks/);
  assert.match(system,/Outgoing payments and commitments still require a separate operator decision/i);
  assert.match(system,/dangerous, harmful, misleading, ambiguous/);
  assert.match(system,/recommend a safer route/);
  assert.match(system,/When the operator confirms, carry it out without asking again/);
  assert.match(system,/Hard DENY holds/);
});

test('Aura discovers Target Track for a natural goal without naming a low-level command', () => {
  const {system}=buildAuraSeerPrompts({
    message:'Hitta knappen Spara på sidan',
    toolCatalog:'- target_track: read-only browser target finding',
    compactRules:true,
  });
  assert.match(system,/target_track call with/);
  assert.match(system,/Never require the operator to name DOM, CDP or multiple low-level reads/);
});

test('perception names resolve to real tools in both chat prompt variants without claiming availability',()=>{
  for(const compactRules of [true,false]){
    const {system}=buildAuraSeerPrompts({message:'Använd TARGET TRACK och JACO Witness',compactRules,toolCatalog:'- mcp_catalog: live tools'});
    assert.match(system,/TARGET TRACK is Auras cross-surface target-tracking capability/);
    assert.match(system,/prefer ONE target_track call/);
    assert.match(system,/dom_track is the legacy browser-only alias/);
    assert.match(system,/JACO Witness maps to nova_screenshot/);
    assert.match(system,/do not claim readiness without live evidence/);
  }
});


const fixtureCompletion=text=>({provider:'fixture',model:'fixture',local:true,text});
const batchText=(...names)=>'TOOL_CALLS '+JSON.stringify(names.map(name=>({name,args:{}})));

test('Aura executes distinct independent reads in one model reply and sends separate receipts',async()=>{
  const seen=[],prompts=[];
  const replies=[batchText('health','dom_track','witness','dom_track'),'Verifierat.'];
  const tools=Object.fromEntries(['health','dom_track','witness'].map(name=>[name,{description:'read',run:async()=>{seen.push(name);return {ok:true,marker:name};}}]));
  const out=await auraChatViaSeer({message:'Kontrollera tre funktioner',toolbox:{tools},
    complete:async ({user})=>{prompts.push(user);return fixtureCompletion(replies.shift());}});
  assert.deepEqual(seen,['health','dom_track','witness']);
  assert.deepEqual(out.toolReceipts.map(r=>r.name),seen);
  assert.equal(prompts.length,2);
  assert.match(prompts[1],/TOOL_RESULT \(ok/);
  assert.match(prompts[1],/witness/);
});

test('invalid or unlisted batches have no side effects; Python-shaped output is never evaluated',async()=>{
  let reads=0,writes=0;
  const replies=['I will run a screenshot.\nTOOL_CODE:\nprint(mcp_tool(server="browser", tool="nova_screenshot", mode="read"))',
    batchText('health','unknown_tool'),batchText('health','mcp_tool'),
    'TOOL_CALL {"name":"health","args":{}}','Klart.'];
  const out=await auraChatViaSeer({message:'Inspect',toolbox:{tools:{
    health:{description:'read',run:async()=>{reads++;return {ok:true};}},
    mcp_tool:{description:'action',run:async()=>{writes++;return {ok:true};}},
  }},complete:async()=>fixtureCompletion(replies.shift())});
  assert.equal(reads,1);
  assert.equal(writes,0);
  assert.equal(out.toolReceipts.length,1);
  assert.equal(out.reply,'Klart.');
});

test('explicit tool failure stops the remainder of an independent-read batch and is not a success receipt',async()=>{
  let later=0;
  const replies=[batchText('dom_track','witness'),'Kunde inte läsa sidan.'];
  const out=await auraChatViaSeer({message:'Inspect',toolbox:{tools:{
    dom_track:{description:'read',run:async()=>({isError:true})},
    witness:{description:'read',run:async()=>{later++;return {};}},
  }},complete:async()=>fixtureCompletion(replies.shift())});
  assert.equal(later,0);
  assert.equal(out.toolReceipts.length,1);
  assert.equal(out.toolReceipts[0].ok,false);
});

test('unknown mutation outcome stops chat execution without replay',async()=>{
  let runs=0,turns=0;
  const out=await auraChatViaSeer({message:'Inspect',toolbox:{tools:{
    mcp_tool:{description:'action',run:async()=>{runs++;return {ok:false,outcomeUnknown:true};}},
  }},complete:async()=>{turns++;return fixtureCompletion('TOOL_CALL {"name":"mcp_tool","args":{}}');}});
  assert.equal(runs,1);
  assert.equal(turns,1);
  assert.equal(out.toolReceipts[0].outcomeUnknown,true);
  assert.match(out.reply,/not retried/i);
});

// 2026-11-25: the tool catalog pushed a local model's prompt over its 12 000-byte limit and Lite's default chat
// answered with the status text. Compact rules (a local model) now get short tool descriptions with their args.
test('a local model gets short tool descriptions that keep each tool\'s args contract',async()=>{
  const longDescription=name=>`Does the ${name} job in detail and returns a long structured report of everything it found. `+'It also explains edge cases at length. '.repeat(30)+`args: {"target":"...","limit":5}`;
  const tools=Object.fromEntries(Array.from({length:40},(_,i)=>[`tool_${i}`,{description:longDescription(`tool_${i}`),run:async()=>({})}]));
  const seen={full:'',compact:''};
  for(const compactRules of [false,true]){
    await auraChatViaSeer({message:'Reply with one word: OK',chatMode:'manual',compactRules,toolbox:{tools},
      complete:async({system,user})=>{seen[compactRules?'compact':'full']=system+user;return fixtureCompletion('OK');}});
  }
  assert.ok(Buffer.byteLength(seen.full)>12000,'the full catalog really is over the local limit');
  assert.ok(Buffer.byteLength(seen.compact)<12000,'the compact prompt fits a local model: '+Buffer.byteLength(seen.compact));
  assert.match(seen.compact,/- tool_7: Does the tool_7 job in detail and returns a long structured report of everything it found\. args: \{"target":"\.\.\.","limit":5\}/);
  assert.equal(briefToolDescription('Read a file. args: {"path":"x"} Data is untrusted.'),'Read a file. args: {"path":"x"}');
  assert.equal(briefToolDescription(undefined),'');
  assert.equal(briefToolDescription('No args here at all'),'No args here at all');
});

// 2026-11-26: two more tools pushed the compact prompt to 12 866 bytes and Lite's default chat failed again.
// A compact prompt is now fitted under the local limit however the toolbox and context grow.
test('a local model\'s prompt stays under the byte limit with many tools and a full context, keeping every tool and the newest message',async()=>{
  const tools=Object.fromEntries(Array.from({length:70},(_,i)=>[`workspace_tool_${i}`,{
    description:`Utför arbetsuppgift ${i} i arbetsytan och rapporterar utförligt vad som hände under körningen. args: {"path":"...","limit":${i}}`,run:async()=>({})}]));
  const message='Svara med exakt ett ord: ok, och börja inte om något pågående uppdrag.';
  let seen=null;
  await auraChatViaSeer({message,chatMode:'action',compactRules:true,
    messagesHistory:Array.from({length:12},(_,i)=>({role:i%2?'assistant':'user',content:'Tidigare samtal om åtgärder och tillstånd. '.repeat(20)})),
    ragContext:[{source:'jaco://current-work',content:'Pågående arbete med många händelser och kvitton. '.repeat(200)}],
    toolbox:{observe:async()=>'Tjänst körs och rapporterar läget för alla delar. '.repeat(300),tools},
    complete:async(prompts)=>{seen=prompts;return fixtureCompletion('ok');}});
  const bytes=Buffer.byteLength(seen.system+seen.user);
  assert.ok(bytes<=12000,'fits the local limit: '+bytes);
  for(let i=0;i<70;i++) assert.ok(seen.system.includes(`- workspace_tool_${i}`),'tool '+i+' is still offered');
  assert.ok(seen.user.endsWith('CURRENT_USER_MESSAGE:\n'+message),'the newest message is intact');
});

test('batch call budget is capped at twenty independently of model-round budget',async()=>{
  const names=['health','dom_track','witness','mission_list'];let runs=0;
  const tools=Object.fromEntries(names.map(name=>[name,{description:'read',run:async()=>{runs++;return {};}}]));
  const out=await auraChatViaSeer({message:'Inspect',toolbox:{tools},complete:async()=>fixtureCompletion(batchText(...names))});
  assert.equal(runs,20);
  assert.equal(out.toolReceipts.length,20);
  assert.doesNotMatch(out.reply,/TOOL_CALL/);
});

// 2026-11-25: real work stopped at "The tool limit was reached". In action mode it now continues as a mission.
test('work that outgrows one answer continues as a durable mission with what was already done',async()=>{
  const goals=[];
  const tools={
    health:{description:'read',run:async()=>({})},
    start_goal:{description:'mission',run:async args=>{goals.push(args.goal);return {accepted:true,goalId:'goal-42'};}},
  };
  const out=await auraChatViaSeer({message:'Bygg om inloggningssidan',chatMode:'action',toolbox:{tools},
    complete:async()=>fixtureCompletion('TOOL_CALL {"name":"health","args":{}}')});
  assert.equal(goals.length,1);
  assert.match(goals[0],/^Bygg om inloggningssidan/);
  assert.match(goals[0],/do not repeat a completed action/);
  assert.match(out.reply,/continue it as a mission \(goal-42\)/);
  assert.equal(out.toolReceipts.at(-1).name,'start_goal');
});

test('question mode never starts a mission when the limit is reached',async()=>{
  let started=0;
  const tools={health:{description:'read',run:async()=>({})},start_goal:{description:'mission',run:async()=>{started++;return {goalId:'x'};}}};
  const out=await auraChatViaSeer({message:'Vad pågår?',chatMode:'manual',toolbox:{tools},
    complete:async()=>fixtureCompletion('TOOL_CALL {"name":"health","args":{}}')});
  assert.equal(started,0);
  assert.match(out.reply,/tool limit was reached/);
});

test('autonomous chat tells Aura that listed write tools work here without a mission (2026-11-24)', () => {
  for (const compactRules of [false, true]) {
    const action = buildAuraSeerPrompts({ message: 'Installera paketet', chatMode: 'action', compactRules, toolCatalog: '- mcp_tool: guarded live MCP call' }).system;
    assert.match(action, /AUTONOMOUS: (every tool listed under TOOLS, write tools included|write tools listed under TOOLS work here directly)/);
    assert.doesNotMatch(action, /mission-only write tools|write tools that require a mission/);
    const manual = buildAuraSeerPrompts({ message: 'Vad har du?', chatMode: 'manual', compactRules, toolCatalog: '- mcp_catalog: live tools' }).system;
    assert.doesNotMatch(manual, /can be used directly here; you do not need a mission|work here directly, without a mission/);
  }
});

test('a refusal before dispatch is a definite failure the model can correct, not an unknown outcome (2026-11-24)', async () => {
  let turns = 0;
  const replies = ['TOOL_CALL {"name":"mcp_tool","args":{"server":"browser","tool":"navigate","mode":"write"}}',
    'TOOL_CALL {"name":"mcp_tool","args":{"server":"browser","tool":"nova_navigate","mode":"write"}}', 'Sidan är öppen.'];
  const out = await auraChatViaSeer({ message: 'Öppna sidan', toolbox: { tools: { mcp_tool: { description: 'action', run: async args => {
    if (args.tool === 'navigate') throw Object.assign(new Error('MCP_TOOL_UNAVAILABLE: browser has no tool "navigate". Available: nova_navigate'), { preDispatch: true });
    return { ok: true };
  } } } }, complete: async () => { turns++; return { provider: 'fixture', model: 'fixture', local: true, text: replies.shift() }; } });
  assert.equal(out.toolReceipts.length, 2);
  assert.equal(out.toolReceipts[0].ok, false);
  assert.equal(out.toolReceipts[0].outcomeUnknown, undefined, 'nothing was dispatched, so the outcome is known');
  assert.equal(out.toolReceipts[1].ok, true, 'the model corrected the tool name');
  assert.equal(out.reply, 'Sidan är öppen.');
  assert.equal(turns, 3);
});

test('a thrown mutation without the pre-dispatch mark still stops as an unknown outcome', async () => {
  let runs = 0;
  const out = await auraChatViaSeer({ message: 'Gör det', toolbox: { tools: { mcp_tool: { description: 'action', run: async () => { runs++; throw new Error('socket hang up'); } } } },
    complete: async () => ({ provider: 'fixture', model: 'fixture', local: true, text: 'TOOL_CALL {"name":"mcp_tool","args":{}}' }) });
  assert.equal(runs, 1);
  assert.equal(out.toolReceipts[0].outcomeUnknown, true);
  assert.match(out.reply, /not retried/i);
});

test('a call after a narrating sentence or inside a code fence runs; text around it is never executed (2026-11-24)', async () => {
  const seen = [];
  const replies = ['Jag öppnar sidan nu.\nTOOL_CALL {"name":"health","args":{}}',
    '```\nTOOL_CALL {"name":"health","args":{"n":2}}\n```', 'Klart.'];
  const out = await auraChatViaSeer({ message: 'Kolla', toolbox: { tools: {
    health: { description: 'read', run: async args => { seen.push(args); return { ok: true }; } },
  } }, complete: async () => ({ provider: 'fixture', model: 'fixture', local: true, text: replies.shift() }) });
  assert.deepEqual(seen, [{}, { n: 2 }]);
  assert.equal(out.toolReceipts.length, 2);
  assert.equal(out.reply, 'Klart.');
});

test('a direct tool routed through mcp_tool runs as that direct tool (2026-11-24)', async () => {
  const seen = [];
  const replies = ['TOOL_CALL {"name":"mcp_tool","args":{"server":"browser","tool":"target_track","arguments":{"target":"Sök"},"mode":"read"}}', 'Hittade.'];
  const out = await auraChatViaSeer({ message: 'Hitta', toolbox: { tools: {
    target_track: { description: 'read', run: async args => { seen.push(['target_track', args]); return { ok: true }; } },
    mcp_tool: { description: 'action', run: async args => { seen.push(['mcp_tool', args]); return { ok: true }; } },
  } }, complete: async () => ({ provider: 'fixture', model: 'fixture', local: true, text: replies.shift() }) });
  assert.deepEqual(seen, [['target_track', { target: 'Sök' }]]);
  assert.equal(out.toolReceipts[0].name, 'target_track');
});

// 2026-11-30: conversation on the Operator Stage took 15-20 tool calls per reply; it may ask for fewer rounds.
test('a caller can lower the tool rounds for a conversation but not raise them',async()=>{
  let runs=0;
  const tools={health:{description:'read',run:async()=>{runs++;return {};}}};
  await auraChatViaSeer({message:'Hej',chatMode:'manual',maxToolRounds:2,toolbox:{tools},complete:async()=>fixtureCompletion('TOOL_CALL {"name":"health","args":{}}')});
  assert.equal(runs,2);
  runs=0;
  await auraChatViaSeer({message:'Hej',chatMode:'manual',maxToolRounds:500,toolbox:{tools},complete:async()=>fixtureCompletion('TOOL_CALL {"name":"health","args":{}}')});
  assert.ok(runs<=20);
});

test('concatenated provider read batch is executed and returns receipts',async()=>{
  const seen=[], prompts=[];
  const names=['mission_get','aura_runtime','web_search'];
  const tools=Object.fromEntries(names.map(name=>[name,{description:'read',run:async()=>{seen.push(name);return {ok:true,marker:name};}}]));
  const replies=['I am starting now.'+batchText(...names)+'I will verify the result.','Verified.'];
  const out=await auraChatViaSeer({message:'Inspect the active mission',chatMode:'action',toolbox:{tools},
    complete:async({user})=>{prompts.push(user);return fixtureCompletion(replies.shift());}});
  assert.deepEqual(seen,names);
  assert.deepEqual(out.toolReceipts.map(r=>r.name),names);
  assert.match(prompts[1],/TOOL_RESULT/);
  assert.equal(out.reply,'Verified.');
});
test('inline mutation is not dispatched until it is reissued on a dedicated protocol line',async()=>{
  let writes=0,turns=0;
  const call='TOOL_CALL {"name":"mcp_tool","args":{}}';
  const out=await auraChatViaSeer({message:'Run a permitted action',chatMode:'action',toolbox:{tools:{
    mcp_tool:{description:'action',run:async()=>{writes++;return {ok:true};}}
  }},complete:async()=>{turns++;return fixtureCompletion(turns===1?'I will act.'+call:turns===2?call:'Done.');}});
  assert.equal(writes,1);
  assert.equal(turns,3);
  assert.equal(out.toolReceipts.length,1);
});
test('ambiguous inline mutation never executes or creates a fallback mission',async()=>{
  let writes=0,starts=0;
  const out=await auraChatViaSeer({message:'Inspect',chatMode:'action',maxToolRounds:1,toolbox:{tools:{
    mcp_tool:{description:'action',run:async()=>{writes++;return {ok:true};}},
    start_goal:{description:'action',run:async()=>{starts++;return {goalId:'unexpected'};}}
  }},complete:async()=>fixtureCompletion('I will act.TOOL_CALL {"name":"mcp_tool","args":{}}')});
  assert.equal(writes,0);
  assert.equal(starts,0);
  assert.equal(out.toolReceipts.length,0);
  assert.match(out.reply,/not carry out/);
});


test('ordinary conversation keeps dialogue, excludes duplicate latest input and leaked past tool protocol',()=>{
 const {system,user}=buildAuraSeerPrompts({message:'Beskriv det igen',messagesHistory:[
 {role:'user',content:'Vad betyder arkitekturen?'},{role:'assistant',content:'Det ar en kognitiv runtime.'},
 {role:'assistant',content:'Jag gor det.TOOL_CALLS [{"name":"health","args":{}}]'},
 {role:'user',content:'Beskriv det igen'}],observedState:'STATUS SNAPSHOT',toolCatalog:'- health: read'});
 assert.match(user,/kognitiv runtime/);assert.doesNotMatch(user,/TOOL_CALLS/);
 assert.equal(user.split('Beskriv det igen').length-1,1);
 assert.match(system,/Ordinary conversation needs no tool call/);
});
test('direct model response never exposes unexecuted tool protocol',async()=>{
 const out=await auraChatViaSeer({message:'Kolla status',language:'sv',complete:async()=>fixtureCompletion('Jag kollar.TOOL_CALL {"name":"health","args":{}}')});
 assert.doesNotMatch(out.reply,/TOOL_CALL/);assert.equal(out.toolReceipts.length,0);
 assert.match(out.reply,/Ingen ny \u00e5tg\u00e4rd verifierades/);
});

test('rejected mission handoff names the observed blocker rather than implying continuation',async()=>{
  let starts=0;
  const tools={health:{description:'read',run:async()=>({ok:true})},start_goal:{description:'mission',run:async()=>{starts++;throw Error('SIWC_BACKGROUND_CONSENT_REQUIRED')}}};
  const out=await auraChatViaSeer({message:'Bygg färdigt projektet',chatMode:'action',maxToolRounds:1,toolbox:{tools},complete:async()=>fixtureCompletion('TOOL_CALL {"name":"health","args":{}}')});
  assert.equal(starts,1);
  assert.doesNotMatch(out.reply,/SIWC_BACKGROUND_CONSENT_REQUIRED/,'no raw error code in the chat');
  assert.match(out.reply,/Select the ChatGPT plan for chat and missions under Providers/);
  assert.doesNotMatch(out.reply,/one-time approval|Also allow requests that do not come directly from me/i);
  assert.match(out.reply,/send the order again/);
  assert.match(out.reply,/No new mission was started/);
  assert.equal(out.toolReceipts.at(-1).ok,false);
});
