import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describeModelBlocker } from '../../agents/lib/plan-model-authority.mjs';

// Every way the model gate can refuse a goal has a reason and one next step the operator can take.
const cases = {
  AURA_PLAN_SELECTION_CHANGED: /Model/,            // plan off or another model selected
  AURA_MODEL_SELECTION_CHANGED: /Model/,
  SIWC_BACKGROUND_CONSENT_REQUIRED: /select the ChatGPT plan for chat and missions/i, // explicit single model choice
  SIWC_RECONNECT_REQUIRED: /sign in/i,             // sign-in expired
  AURA_MODEL_SELECTION_REQUIRED: /choose/i,
};
for (const [code, next] of Object.entries(cases)) {
  test(`${code} gets a reason and a next step`, () => {
    const help = describeModelBlocker(code);
    assert.equal(help.code, code);
    assert.ok(help.reason.length > 20 && !help.reason.includes(code));
    assert.match(help.next, next);
    if(code==='SIWC_BACKGROUND_CONSENT_REQUIRED'){
      assert.doesNotMatch(help.next,/one-time approval|Also allow requests that do not come directly from me/i);
      assert.match(help.next,/send the goal again/i);
    }
  });
}
test('an unknown blocker still gets a next step and never picks a model', () => {
  const help = describeModelBlocker('SOMETHING_NEW');
  assert.equal(help.code, 'SOMETHING_NEW');
  assert.ok(help.next);
  assert.doesNotMatch(JSON.stringify(help), /gpt|paid|switch to/i);
});
test('start-goal and the chat panel carry the help to the operator', () => {
  const server = fs.readFileSync(new URL('../../runtime/server.ts', import.meta.url), 'utf8');
  assert.equal(server.split('modelBlockerHelp: describeModelBlocker(modelBlocker)').length - 1, 2);
  const panel = fs.readFileSync(new URL('../../runtime/src/components/AuraChatPanel.tsx', import.meta.url), 'utf8');
  assert.equal(panel.split('reportBlockedModel(accepted.goal.id, accepted.modelBlockerHelp)').length - 1, 2);
});
