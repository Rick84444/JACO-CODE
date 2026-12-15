import assert from 'node:assert/strict';
import test from 'node:test';
import { preflightListenerEvidence } from '../../agents/lib/local-stack.mjs';

const reason = 'OTHER_JACO_INSTANCE_RUNNING';

test('startup blocker uses the actual resolved SEER port and distinct positive PIDs', () => {
  const service = { id: 'seer', url: 'http://127.0.0.1:2999/health' };
  assert.deepEqual(preflightListenerEvidence(service, reason, [44, 12, 44, -1, 0, '9', NaN]), {
    service: 'seer', port: 2999, reason, pids: [12, 44],
  });
});

test('missing PID observation stays unknown instead of guessing the owner', () => {
  const service = { id: 'runtime', url: 'http://127.0.0.1:3002/api/runtime/identity' };
  assert.deepEqual(preflightListenerEvidence(service, reason), {
    service: 'runtime', port: 3002, reason, pids: [],
  });
});
