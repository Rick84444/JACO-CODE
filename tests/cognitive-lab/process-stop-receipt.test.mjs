import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {loadTask,checkTests,reviewCandidate,policyViolations} from '../../agents/lib/cognitive-tool-loop.mjs';
test('exact receipt predicate: prior generic DONE+verified baseline versus new identity binding',async t=>{
 const task=loadTask('process-stop-receipt',fileURLToPath(new URL('./fixtures/',import.meta.url)));
 const candidate=fileURLToPath(new URL('../../site/jacocode.com/process-stop-receipt.mjs',import.meta.url));
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-process-receipt-lab-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const baseline=path.join(temp,'baseline.mjs');
 // Exact previous gateway green status notion before identity/result checks.
 fs.writeFileSync(baseline,"export function processStopReceiptMatches(_expected,receipt){return Boolean(receipt?.status==='DONE'&&receipt.verified===true);}");
 const checked=await checkTests(fs.readFileSync(path.join(task.dir,'review.mjs'),'utf8'));assert.equal(checked.accepted,true,checked.reason);
 const before=await reviewCandidate(task,baseline);assert.equal(before.total,14);assert.ok(before.passed<before.total);
 assert.deepEqual(policyViolations(fs.readFileSync(candidate,'utf8')),[]);
 const after=await reviewCandidate(task,candidate);assert.equal(after.total,14);assert.equal(after.passed,14,JSON.stringify(after.cases));assert.equal(after.accepted,true);
 console.log('PROCESS_RECEIPT_LAB '+before.passed+'/'+before.total+' -> '+after.passed+'/'+after.total);
});
