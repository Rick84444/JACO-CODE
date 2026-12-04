import test from 'node:test';
import assert from 'node:assert/strict';
import {computeDecisionSnapshot} from '../../agents/lib/compute-observations.mjs';
import {ollamaComputeOptions} from '../../agents/lib/ollama-compute.mjs';
test('records only bounded routing observations, never prompts or completion claims',()=>{
 for(let i=0;i<25;i++)ollamaComputeOptions({model:'model-'+i,workload:'chat',promptBytes:123,env:{JACO_OLLAMA_COMPUTE_MODE:'cpu'}});
 const records=computeDecisionSnapshot();
 assert.equal(records.length,20);
 assert.equal(records[0].model,'model-24');
 assert.equal(records[0].mode,'cpu');
 assert.equal(records[0].reason,'explicit_operator_override');
 assert.equal(records[0].samples,0);
 assert.equal('promptBytes' in records[0],false);
 assert.equal('completed' in records[0],false);
 records[0].mode='invalid';
 assert.equal(computeDecisionSnapshot()[0].mode,'cpu');
});
