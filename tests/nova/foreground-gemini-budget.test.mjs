import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
const workspaceRoot=path.join(import.meta.dirname,'synthetic-no-mandate-fixture');
import { foregroundGeminiTurn, auraStatusReply } from '../../agents/lib/aura-always-answers.mjs';
import { auraChatViaSeer } from '../../agents/lib/aura-seer-chat.mjs';
import { inferWithReserves } from '../../agents/lib/aura-reserves.mjs';
import { moveNeedsOperator } from '../../runtime/src/server/connected/scheduledAgentBoard.mjs';
import { providerCallTimeoutMs } from '../../runtime/src/server/connected/providerRegistry.mjs';
import { AURA_IDENTITY_PROMPT } from '../../agents/lib/aura-identity.mjs';

const gem={id:'gemini',baseUrl:'https://fixture.invalid/v1'};
const reserve={id:'deepseek',baseUrl:'https://fixture.invalid/v1'};
const epoch=1800000000000;

test('Gemini foreground has 180s per request, other cloud routes keep 60s',()=>{
 assert.equal(providerCallTimeoutMs(gem),60000);
 assert.equal(providerCallTimeoutMs(gem,{foregroundGeminiDeadlineAt:epoch+300000,now:()=>epoch}),180000);
 assert.equal(providerCallTimeoutMs(reserve,{foregroundGeminiDeadlineAt:epoch+300000,now:()=>epoch}),60000);
 assert.equal(providerCallTimeoutMs(gem,{foregroundGeminiDeadlineAt:epoch+4000,now:()=>epoch}),3000);
 assert.throws(()=>providerCallTimeoutMs(gem,{foregroundGeminiDeadlineAt:epoch+3999,now:()=>epoch}),e=>e.preDispatch===true);
});

test('one hour of synthetic foreground turns renews the deadline, not the session',async()=>{
 let clock=epoch,calls=0;const history=[];
 for(let i=0;i<40;i++){const turn=foregroundGeminiTurn({now:()=>clock,turnMs:300000});
  const message='Synthetic turn '+i;
  const r=await auraChatViaSeer({workspaceRoot,message,messagesHistory:history,contextChars:24000,chatMode:'manual',language:'en',assertActive:turn.assertActive,complete:async()=>{calls++;clock+=90000;return {text:'fixture '+i,provider:'gemini',model:'fixture',local:false}}});
  assert.equal(r.reply,'fixture '+i);assert.equal(turn.deadlineAt-clock,210000);
  history.push({role:'user',content:message},{role:'assistant',content:r.reply});
 }
 assert.equal(calls,40);assert.equal(clock-epoch,3600000);
});

test('unknown outcome never dispatches reserve and retains no blind resend advice',async()=>{
 const primary={providerId:'gemini',model:'gemini-fixture'};
 let calls=0;
 const options={catalog:[{id:'deepseek',credentialReady:true,defaultModel:'reserve-fixture'}],approved:()=>['gemini','deepseek'],current:()=>true,now:()=>epoch,complete:async()=>{calls++;return {text:'',costStatus:'OUTCOME_UNKNOWN'}}};
 await assert.rejects(inferWithReserves(primary,options),/AURA_PROVIDER_OUTCOME_UNKNOWN/);
 assert.equal(calls,1);
 const reply=auraStatusReply(['AURA_PROVIDER_OUTCOME_UNKNOWN'],{language:'en'}).reply;
 assert.match(reply,/do not retry/i);assert.doesNotMatch(reply,/you can send it again/i);
});

test('late verified tool retains receipt and starts no second inference',async()=>{
 let clock=epoch,models=0,tools=0;const turn=foregroundGeminiTurn({now:()=>clock});
 const r=await auraChatViaSeer({workspaceRoot,message:'fixture',chatMode:'action',language:'en',assertActive:turn.assertActive,markEffect:turn.markEffect,onToolReceipt:turn.noteReceipt,maxToolRounds:2,complete:async()=>{models++;return {text:'TOOL_CALL {"name":"write_test","args":{}}',provider:'gemini',model:'fixture',local:false}},toolbox:{observe:async()=>'',tools:{write_test:{description:'synthetic only',run:async()=>{tools++;clock=turn.deadlineAt+1;return {ok:true,verified:true}}}}}});
 assert.equal(models,1);assert.equal(tools,1);assert.equal(r.toolReceipts[0].ok,true);assert.equal(turn.receiptSnapshot()[0].ok,true);assert.equal(r.degraded,true);
});

test('ordinary technical subgoal does not require separate approval',()=>{
 assert.equal(moveNeedsOperator({risk:.9}),false);
 for(const consequence of ['FINANCIAL','EXTERNAL_COMMITMENT','IRREVERSIBLE'])assert.equal(moveNeedsOperator({consequence}),true);
 assert.match(AURA_IDENTITY_PROMPT,/ordinary technical subgoals without asking/);
 assert.match(AURA_IDENTITY_PROMPT,/actual separate authority boundary/);
});
