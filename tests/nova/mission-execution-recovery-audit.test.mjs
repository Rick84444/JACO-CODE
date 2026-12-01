import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyToolFailure,diagnoseToolFailure} from '../../agents/lib/tool-failure-diagnosis.mjs';
import {isRecoverableToolHealthError} from '../../agents/lib/mission-health-policy.mjs';
import {hintFor} from '../../agents/lib/agent-loop.mjs';
test('unknown browser server triggers catalog recovery without starting it',async()=>{const error='MCP_SERVER_UNKNOWN:cdp';const d=await diagnoseToolFailure({receipt:{error},startServer:()=>{throw Error('must not start');},ensureStack:()=>{throw Error('must not restart');}});assert.equal(d.kind,'CATALOG_MISMATCH');assert.equal(d.server,'cdp');assert.deepEqual(d.actions,[]);assert.match(d.text,/browser\/nova_targets only if/);assert.equal(isRecoverableToolHealthError(error),true);assert.match(hintFor({error}),/exact advertised/);});
test('read-mode refusal requests read alternative, not a permission escalation',()=>{const error='MCP_TOOL_NOT_READ_ONLY:cloudflare-api.search';assert.equal(classifyToolFailure(error).kind,'WRONG_TOOL_MODE');assert.equal(isRecoverableToolHealthError(error),true);assert.match(hintFor({error}),/read-only alternative/);});
test('failed external survey does not restart healthy stack',async()=>{const d=await diagnoseToolFailure({task:{type:'browser-survey-site'},receipt:{error:'fetch failed'},ensureStack:()=>{throw Error('must not restart');}});assert.equal(d.kind,'WEB_READ_FAILED');assert.deepEqual(d.actions,[]);});
test('approval and unknown writes remain guarded',async()=>{assert.equal(isRecoverableToolHealthError('MCP_SERVER_UNKNOWN:cdp POLICY_DENIED'),false);const d=await diagnoseToolFailure({receipt:{outcomeUnknown:true,error:'MCP_SERVER_UNKNOWN:cdp'}});assert.equal(d.kind,'NEEDS_OPERATOR');assert.deepEqual(d.actions,[]);});
