import test from 'node:test';
import assert from 'node:assert/strict';
import { ownsListener } from '../../agents/lib/local-stack.mjs';

const RUNTIME = 36276, FOREIGN = 999;
const seer = { id: 'seer', url: 'http://127.0.0.1:2999/health' };
const io = (listener, records = { runtime: RUNTIME }) => ({ platform: 'win32', pendingProcess: (_c, id) => records[id] ?? null, listenerPid: () => listener });
const hosted = { env: { JACO_SEER_HOST: 'runtime' } };

test('SEER hosted by the runtime is owned through the runtime process record', () => {
  assert.equal(ownsListener(hosted, seer, io(RUNTIME)), true);
});
test('a foreign SEER listener is still refused', () => {
  assert.equal(ownsListener(hosted, seer, io(FOREIGN)), false);
  assert.equal(ownsListener(hosted, seer, io(RUNTIME, {})), false);
});
test('a separately hosted SEER needs its own record', () => {
  assert.equal(ownsListener({ env: {} }, seer, io(RUNTIME)), false);
  assert.equal(ownsListener({ env: {} }, seer, io(77, { seer: 77 })), true);
});
test('the runtime record does not vouch for other services', () => {
  assert.equal(ownsListener(hosted, { id: 'a2a', url: 'http://127.0.0.1:2998' }, io(RUNTIME)), false);
});
