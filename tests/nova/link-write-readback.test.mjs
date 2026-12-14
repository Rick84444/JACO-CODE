import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createLinkWorkspace, verifyApprovedLinkWrite } from '../../runtime/src/server/connected/linkWorkspace.mjs';

test('approved write receipt hashes exact bytes from disk; equal-sized wrong content and hardlinks fail', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jaco-write-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sample.txt');
  const content = 'räksmörgås';
  await fs.writeFile(file, content);
  const proof = await verifyApprovedLinkWrite(file, content);
  assert.deepEqual(proof, { afterHash: createHash('sha256').update(content).digest('hex'), bytes: Buffer.byteLength(content), independentlyReadBack: true });
  await assert.rejects(verifyApprovedLinkWrite(file, 'räksmörgåx'), /LINK_WRITE_READBACK_UNVERIFIED/);
  await fs.link(file, path.join(dir, 'duplicate.txt'));
  await assert.rejects(verifyApprovedLinkWrite(file, content), /LINK_WRITE_READBACK_UNVERIFIED/);
});

test('status never verifies pending, legacy DONE, failed readback or malformed evidence', () => {
  const action = { source: 'link-assistant', type: 'file_write', status: 'pending' };
  const workspace = createLinkWorkspace({ find: () => action });
  assert.equal(workspace.status('write-1').verified, false);
  action.status = 'executed';
  for (const result of [{ success: true, afterHash: 'a'.repeat(16) }, { success: false }, { success: true, independentlyReadBack: true, afterHash: 'bad', bytes: 13 }]) {
    action.result = result;
    assert.equal(workspace.status('write-1').status, 'UNKNOWN');
    assert.equal(workspace.status('write-1').afterHash, undefined);
  }
  action.result = { success: true, independentlyReadBack: true, afterHash: 'a'.repeat(64), bytes: 13 };
  assert.equal(workspace.status('write-1').status, 'DONE');
  assert.equal(workspace.status('write-1').verified, true);
  assert.equal(workspace.status('write-1').bytes, 13);
});