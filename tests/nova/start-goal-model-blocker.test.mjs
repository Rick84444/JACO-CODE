import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const server = fs.readFileSync(new URL('../../runtime/server.ts', import.meta.url), 'utf8');
const start = server.indexOf("app.post('/api/aura/workbench/start-goal'");
const segment = server.slice(start, server.indexOf('// Routines:', start));

test('start-goal saves the goal before the model gate can refuse it', () => {
  assert.ok(start > 0);
  // A planner-selection or background-consent blocker is recorded, never a
  // 409 that makes the goal vanish before it reaches the plan.
  assert.match(segment, /let modelBlocker: string \| null = null;/);
  assert.match(segment, /modelBlocker = String\(error\?\.message \|\| error\);/);
  assert.doesNotMatch(segment, /return res\.status\(409\)\.json\(\{success:false,error:'AURA_PLAN_SELECTION_CHANGED'\}\)/);
  assert.doesNotMatch(segment, /catch \(error:any\) \{ return res\.status\(409\)/);
  // Admission still runs and the exact blocker rides on the receipt.
  assert.match(segment, /const admitted: any = await submitAuraGoal\(/);
  assert.match(segment, /\.\.\.\(modelBlocker \? \{ modelBlocker, modelBlockerHelp: describeModelBlocker\(modelBlocker\) \} : \{\}\)/);
});