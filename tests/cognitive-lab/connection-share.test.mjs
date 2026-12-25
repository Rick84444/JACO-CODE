import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadTask,checkTests,reviewCandidate,policyViolations} from '../../agents/lib/cognitive-tool-loop.mjs';
test('independent Cognitive Lab connection authorization matrix',async()=>{
 const task=loadTask('connection-share',fileURLToPath(new URL('./fixtures/',import.meta.url)));
 const candidate=fileURLToPath(new URL('../../runtime/src/server/connected/connectionShare.mjs',import.meta.url));
 assert.deepEqual(policyViolations(fs.readFileSync(candidate,'utf8')),[]);
 const checked=await checkTests(fs.readFileSync(path.join(task.dir,'review.mjs'),'utf8'));
 assert.equal(checked.accepted,true,checked.reason);
 const report=await reviewCandidate(task,candidate);
 assert.equal(report.total,14);assert.equal(report.passed,14,JSON.stringify(report.cases));assert.equal(report.accepted,true);
});
