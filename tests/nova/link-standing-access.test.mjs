// Standing local access is on from the start and stays the operator's own switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLinkStandingAccess } from '../../runtime/src/server/connected/linkStandingAccess.mjs';

test('standing access is on by default, the operator can turn it off and on, and the env overrides', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-standing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state', 'standing.json');
  const access = createLinkStandingAccess({ file, env: {} });
  assert.deepEqual(access.status(), { enabled: true, source: 'default', changedAt: null });
  assert.equal(access.set(false).enabled, false);
  assert.equal(createLinkStandingAccess({ file, env: {} }).enabled(), false, 'the operator choice survives a restart');
  assert.equal(access.set(true).source, 'operator');
  assert.equal(createLinkStandingAccess({ file, env: { JACO_LINK_STANDING_ACCESS: '0' } }).enabled(), false);
  assert.throws(() => createLinkStandingAccess({ file, env: { JACO_LINK_STANDING_ACCESS: '0' } }).set(true), /STANDING_ACCESS_SET_BY_ENV/);
});
