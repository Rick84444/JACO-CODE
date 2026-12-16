import test from 'node:test';
import assert from 'node:assert/strict';
import { projectLinkReceipts } from '../../runtime/src/server/connected/linkReceipts.mjs';

const hash = '212880f2e51265a72778f4f422f7d77902df48454c3e514137d517fccc47c5de';
const actions = [
  { id: 'action-1', source: 'operator', type: 'file_write', label: 'local', currentCode: 'secret-old', newContent: 'secret-new' },
  { id: 'action-1797385334688-df08fcec', source: 'link-assistant', type: 'file_write', createdAt: '2026-12-16T01:42:00.000Z',
    label: 'Meta Muse created muse-mandatprov-20261216.txt within mandate', targetFilePath: 'muse-mandatprov-20261216.txt',
    fullPath: 'C:/private/muse-mandatprov-20261216.txt', currentCode: 'secret-old', newContent: 'secret-new' },
  { id: 'action-2', source: 'link-assistant', type: 'named_command', label: 'ran node_version', command: 'node_version' },
];
const statusOf = id => id === 'action-1797385334688-df08fcec'
  ? { status: 'DONE', verified: true, afterHash: hash, mandateId: undefined, path: 'muse-mandatprov-20261216.txt', bytes: 209, output: 'secret-output' }
  : { status: 'DONE', verified: true, afterHash: 'not-a-hash', mandateId: 'mandate-1', output: 'secret-output' };

test('only chat receipts, newest first, identical fields to the harness receipt', () => {
  const receipts = projectLinkReceipts(actions, statusOf);
  assert.deepEqual(receipts.map(r => r.actionId), ['action-2', 'action-1797385334688-df08fcec']);
  const receipt = receipts[1];
  assert.equal(receipt.status, 'DONE');
  assert.equal(receipt.verified, true);
  assert.equal(receipt.sha256, hash);
  assert.equal(receipt.bytes, 209);
  assert.equal(receipt.path, 'muse-mandatprov-20261216.txt');
});

test('missing mandateId and invalid hash stay null, never invented', () => {
  const receipts = projectLinkReceipts(actions, statusOf);
  assert.equal(receipts[1].mandateId, null);
  assert.equal(receipts[0].sha256, null);
  assert.equal(receipts[0].mandateId, 'mandate-1');
});

test('projection never leaks file content, full paths or command output', () => {
  const text = JSON.stringify(projectLinkReceipts(actions, statusOf));
  assert.equal(text.includes('secret'), false);
  assert.equal(text.includes('C:/private'), false);
});

test('limit caps the list and a broken status lookup is UNKNOWN, not green', () => {
  assert.equal(projectLinkReceipts(actions, statusOf, 1).length, 1);
  const [receipt] = projectLinkReceipts(actions.slice(1, 2), () => { throw new Error('NOT_FOUND'); });
  assert.equal(receipt.status, 'UNKNOWN');
  assert.equal(receipt.verified, false);
  assert.equal(receipt.sha256, null);
});
