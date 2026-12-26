import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {isDirectLocalTaskRequest, chatGoalAdmissionBlocker, admitChatGoal} from '../../runtime/src/server/connected/chatGoalAdmissionPolicy.mjs';

const request = () => ({headers:{host:'127.0.0.1:3000',origin:'http://127.0.0.1:3000','sec-fetch-site':'same-origin'},socket:{remoteAddress:'127.0.0.1'}});
const missing = () => { throw Error('SIWC_BACKGROUND_CONSENT_REQUIRED'); };
test('direct local explicit command records intent, without submitting a planning job or granting inference', async () => {
  const blocker = chatGoalAdmissionBlocker({checkBackgroundAuthority:missing,directLocalCommand:isDirectLocalTaskRequest(request())});
  let admitted = 0;
  const input = {goal:'Test the project',requestId:'chat-one'};
  const result = await admitChatGoal({input,blocker,admitOnly:arg=>{assert.equal(arg,input); admitted++; return {goalId:'g1',execution:'NOT_VERIFIED'};},submit:()=>assert.fail('background dispatch')});
  assert.equal(admitted,1);
  assert.equal(result.execution,'NOT_VERIFIED');
  assert.equal(blocker,'SIWC_BACKGROUND_CONSENT_REQUIRED');
});
test('normal authorized mission still dispatches normally', async () => {
  const blocker = chatGoalAdmissionBlocker({checkBackgroundAuthority:()=>{}});
  assert.equal(await admitChatGoal({input:{},blocker,admitOnly:()=>assert.fail('registration-only'),submit:()=>42}),42);
});
test('remote, proxy, missing origin and cross-site local requests do not receive this admission concession', () => {
  for (const change of [
    r=>{r.ideSession=true;},r=>{r.socket.remoteAddress='192.0.2.5';},
    r=>{r.headers['x-forwarded-for']='127.0.0.1';},r=>{r.headers['x-forwarded-host']='localhost';},
    r=>{r.headers.forwarded='for=127.0.0.1';},r=>{r.headers['cf-connecting-ip']='192.0.2.5';},
    r=>{r.headers.host='example.com';r.headers.origin='https://example.com';},
    r=>{delete r.headers.origin;},r=>{r.headers.origin='http://attacker.invalid';},
    r=>{r.headers.origin='bad origin';},r=>{r.headers['sec-fetch-site']='cross-site';},
  ]) {
    const r=request(); change(r);
    assert.equal(isDirectLocalTaskRequest(r),false);
    assert.throws(()=>chatGoalAdmissionBlocker({checkBackgroundAuthority:missing,directLocalCommand:isDirectLocalTaskRequest(r)}),/SIWC_BACKGROUND_CONSENT_REQUIRED/);
  }
});
test('model-created and scheduled admissions do not inherit direct command handling', () => {
  assert.throws(()=>chatGoalAdmissionBlocker({checkBackgroundAuthority:missing}),/SIWC_BACKGROUND_CONSENT_REQUIRED/);
});
test('disconnection, changed model and unexpected or revoked authority stay blocked', () => {
  for (const code of ['SIWC_RECONNECT_REQUIRED','AURA_PLAN_SELECTION_CHANGED','MANDATE_DENIED','AURA_PLAN_MODEL_INVALID']) {
    assert.throws(()=>chatGoalAdmissionBlocker({checkBackgroundAuthority:()=>{throw Error(code)},directLocalCommand:true}),{message:code,preDispatch:true});
  }
});
test('unrecognized admission blockers fail closed', async () => {
  await assert.rejects(admitChatGoal({input:{},blocker:'OTHER',admitOnly:()=>assert.fail(),submit:()=>assert.fail()}),/AURA_CHAT_GOAL_BLOCKER_INVALID/);
});
test('server wires direct-command lane separately from model tool and retains the actual background gate', () => {
  const server=fs.readFileSync(new URL('../../runtime/server.ts',import.meta.url),'utf8');
  assert.match(server,/startChatGoal = async \(goal: string, directLocalCommand = false\)/);
  assert.match(server,/startChatGoal\(chatCommand.goal, isDirectLocalTaskRequest\(req\)\)/);
  assert.match(server,/startGoal:\(goal: string\)=>startChatGoal\(goal\)/);
  assert.match(server,/checkBackgroundAuthority:[\s\S]*?assertPlanAuthority\(\{status:chatGPTPlan.status\(\),choice:pinnedPlan,model:pinnedPlan.model,background:true\}\)/);
  assert.match(server,/admitOnly:admitAuraGoalOnly,submit:submitAuraGoal/);
  assert.match(server,/modelBlocker,planning:'BLOCKED'/);
  const worker=server.slice(server.indexOf("app.post('/api/connected/nova/selected-plan-inference'"),server.indexOf("app.post('/api/connected/nova/selected-plan-inference'")+5000);
  assert.match(worker,/background:true/);
});
