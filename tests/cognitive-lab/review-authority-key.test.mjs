import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attestReview, validateReviewAttestation } from '../../agents/lib/cognitive-evidence-authority.mjs';

const hex = 'a'.repeat(64);
const report = {candidate:'hardened', codeHash:hex, total:8, passed:8, accepted:true,
  cases:Array.from({length:8}, () => ({passed:true}))};
const runId = '123e4567-e89b-12d3-a456-426614174000';

test('review authority key works on this platform (Windows ACL, POSIX mode)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-review-authority-'));
  try {
    const attestation = attestReview(root, {runId, candidate:'hardened', report,
      exitCode:0, stdout:'ok', stderr:'', harnessHash:hex, reviewerFingerprint:hex});
    assert.equal(validateReviewAttestation(root,
      {runId, candidate:'hardened', report, attestation, reviewerFingerprint:hex}), true);
    assert.equal(fs.statSync(path.join(root, '.review-authority.key')).size, 32);
  } finally { fs.rmSync(root, {recursive:true, force:true}); }
});

test('unsafe review authority key is rejected', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-review-authority-'));
  try {
    fs.writeFileSync(path.join(root, '.review-authority.key'), Buffer.alloc(16));
    assert.throws(() => attestReview(root, {runId, candidate:'hardened', report,
      exitCode:0, stdout:'ok', stderr:'', harnessHash:hex, reviewerFingerprint:hex}),
      /REVIEW_AUTHORITY_KEY_UNSAFE/);
  } finally { fs.rmSync(root, {recursive:true, force:true}); }
});
