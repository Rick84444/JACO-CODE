import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareCognitiveChat, formatCognitiveChat } from '../../agents/lib/cognitive-chat-preflight.mjs';
import { buildAuraSeerPrompts, auraChatViaSeer } from '../../agents/lib/aura-seer-chat.mjs';
const board={status:'OBSERVED',graphs:[
  {id:'g1',intuition:'Kognitiv kontinuitet',status:'ACTIVE',nodes:[{title:'Minnesindex',status:'RUNNING'},{title:'Komprimering',status:'READY'}]},
  {id:'g2',intuition:'Kommersiell strategi',status:'ACTIVE',nodes:[{title:'Marknadsföring',status:'READY'}]}
]};
test('chat preflight identifies a root from a remembered subgoal without choosing unrelated roots',()=>{
  const result=prepareCognitiveChat({message:'Minns du komprimering som delmål?',strategicContext:JSON.stringify(board)});
  assert.ok(result.routes.includes('recall'));
  assert.ok(result.routes.includes('orientation'));
  assert.equal(result.candidates.length,1);
  assert.equal(result.candidates[0].id,'g1');
  assert.deepEqual(result.candidates[0].current,['Minnesindex']);
  assert.deepEqual(result.candidates[0].next,['Komprimering']);
});
test('ambiguous and unavailable boards are not fabricated; ordinary greetings stay lightweight',()=>{
  assert.equal(prepareCognitiveChat({message:'Hej'}),null);
  assert.deepEqual(prepareCognitiveChat({message:'Vilket är nästa steg?',strategicContext:board}).candidates,[]);
  const missing=prepareCognitiveChat({message:'Vad var vår intuition?',strategicContext:'not-json'});
  assert.equal(missing.boardStatus,'UNAVAILABLE');
  assert.deepEqual(missing.candidates,[]);
  assert.equal(formatCognitiveChat(missing,5),'');
});
test('context focus prioritizes already supplied material without truncating newest user message',()=>{
  const message='Hur fungerar minnesindex i runtime?';
  const options={message,strategicContext:JSON.stringify(board),contextChars:5200,
    ragContext:[{source:'unrelated',content:'x'.repeat(6000)},{source:'relevant',content:'minnesindex runtime RELEVANT_EVIDENCE'}]};
  const pre=prepareCognitiveChat(options);
  assert.equal(pre.matchingContext[0].source,'relevant');
  const prompt=buildAuraSeerPrompts(options);
  assert.match(prompt.user,/COGNITIVE_PREFLIGHT/);
  assert.match(prompt.user,/RELEVANT_EVIDENCE/);
  assert.ok(prompt.user.endsWith(message));
  assert.ok(prompt.user.length<=5200);
});
test('ordinary answer uses one inference and preflight cannot start a tool',async()=>{
  let modelCalls=0,toolCalls=0;
  const result=await auraChatViaSeer({message:'Minns du komprimering som delmål?',chatMode:'manual',
    toolbox:{observe:async()=>JSON.stringify({gameboard:board}),tools:{start_goal:{description:'not used',run:async()=>{toolCalls++;return {}}}}},
    complete:async({user})=>{modelCalls++;assert.match(user,/COGNITIVE_PREFLIGHT/);return {text:'Ett relevant delmål är komprimering.',provider:'fixture',model:'fixture',local:true}}});
  assert.equal(modelCalls,1);assert.equal(toolCalls,0);assert.equal(result.toolReceipts.length,0);
});

test('preflight is turn-local, reused across tool rounds, and does not add inference calls',async()=>{
  async function run(withTool){
    let reads=0,calls=0;
    const ragContext=[{source:'fixture',get content(){reads++;return 'runtime minnesindex';}}];
    const result=await auraChatViaSeer({message:'Hur fungerar runtime?',chatMode:'manual',ragContext,
      toolbox:{observe:async()=>JSON.stringify({gameboard:board}),tools:{health:{description:'Read health. args: {}',run:async()=>({ok:true})}}},
      complete:async()=>({text:++calls===1&&withTool?'TOOL_CALL {"name":"health","args":{}}':'Runtime svarar.',provider:'fixture',model:'fixture',local:true})});
    assert.ok(Number.isFinite(result.cognitiveTiming.preparationMs));
    assert.ok(result.cognitiveTiming.preparationMs>=0);
    return {reads,calls};
  }
  const single=await run(false), multi=await run(true);
  assert.equal(single.calls,1);
  assert.equal(multi.calls,2);
  assert.equal(multi.reads,single.reads);
});
test('greetings do not scan the knowledge or board inputs',()=>{
  const unreadable=new Proxy([],{get(){throw Error('unexpected scan')}});
  assert.equal(prepareCognitiveChat({message:'Hej!',ragContext:unreadable,strategicContext:unreadable}),null);
});

test('activation knowledge is relevant, compact, and never claims live health',()=>{
  const result=prepareCognitiveChat({message:'Hur aktiveras MCP verktyg och provider vid driftstopp?'});
  assert.ok(result.routes.includes('operations'));
  assert.ok(result.operations.some(x=>x.key==='runtime.activation.mcp'));
  assert.ok(result.operations.some(x=>x.key==='runtime.activation.provider'));
  assert.equal(result.boardStatus,'UNAVAILABLE');
  assert.match(formatCognitiveChat(result,850),/runtime.activation/);
});

 test('coding intent retrieves a concrete source-first procedure without claiming verified behavior',()=>{
  const result=prepareCognitiveChat({message:'Hur ska vi förbättra kodning och refaktorera en funktion?'});
  assert.ok(result.operations.some(x=>x.key==='coding.source.evidence'));
  assert.match(formatCognitiveChat(result,850),/repo_read view:outline/);
  assert.equal(prepareCognitiveChat({message:'Hej'}),null);
});
