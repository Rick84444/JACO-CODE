import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTask, reviewCandidate, checkTests, policyViolations } from '../../agents/lib/cognitive-tool-loop.mjs';

test('private Harness preview passes the independent Cognitive Lab admission matrix', async () => {
  const fixtures=fileURLToPath(new URL('./fixtures/',import.meta.url));
  const task=loadTask('harness-preview-policy',fixtures);
  const candidate=fileURLToPath(new URL('../../site/jacocode.com/mcp-reviewer-preview.mjs',import.meta.url));
  assert.deepEqual(policyViolations(fs.readFileSync(candidate,'utf8')),[]);
  const checked=await checkTests(fs.readFileSync(path.join(task.dir,'review.mjs'),'utf8'));
  assert.equal(checked.accepted,true,checked.reason);
  const report=await reviewCandidate(task,candidate);
  assert.equal(report.total,37);
  assert.equal(report.passed,37,JSON.stringify(report.cases.filter(c=>!c.passed)));
  assert.equal(report.accepted,true);
});
