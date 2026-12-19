import assert from 'node:assert/strict';
import test from 'node:test';
import { preflightListenerEvidence, verifiedWorkplaceSeer } from '../../agents/lib/local-stack.mjs';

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

const node = 'C:\\Users\\rick\\AppData\\Local\\Programs\\JACO CODE\\tools\\node\\node.exe';
const workplaceBirth = '2026-12-15T21:40:00.0000000Z';
const parent = { pid: 401, exe: node, command: '"' + node + '" --experimental-sqlite gateway/src/workplace/workplace-server.mjs', birth: workplaceBirth };
const child = { pid: 402, ppid: 401, exe: node, command: '"' + node + '" --experimental-sqlite gateway/src/seer-start.mjs', birth: '2026-12-15T21:40:00.9010000Z' };
const fixture = { workplacePid: 401, workplaceBirth, node, parent, child };

test('only canonical existing SEER child of current Workplace is owned', () => {
  assert.equal(verifiedWorkplaceSeer(fixture), true);
  assert.equal(verifiedWorkplaceSeer({ ...fixture, child: { ...child, ppid: 400 } }), false);
  assert.equal(verifiedWorkplaceSeer({ ...fixture, child: { ...child, exe: 'C:\\other\\node.exe' } }), false);
  assert.equal(verifiedWorkplaceSeer({ ...fixture, child: { ...child, command: child.command + '.bak' } }), false);
  assert.equal(verifiedWorkplaceSeer({ ...fixture, child: { ...child, command: child.command + ' --extra' } }), false);
  assert.equal(verifiedWorkplaceSeer({ ...fixture, child: { ...child, birth: workplaceBirth } }), false);
  assert.equal(verifiedWorkplaceSeer({ ...fixture, parent: { ...parent, birth: child.birth } }), false);
  assert.equal(verifiedWorkplaceSeer({ ...fixture, parent: { ...parent, command: child.command } }), false);
});
