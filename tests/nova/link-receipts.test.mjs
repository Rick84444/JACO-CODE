import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectLinkReceipts, createLinkReceiptStore, sanitizeLinkReceipt } from '../../runtime/src/server/connected/linkReceipts.mjs';
import { createLinkWorkspace } from '../../runtime/src/server/connected/linkWorkspace.mjs';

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


function durableBuild(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-receipts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const grant = path.join(root, '.jaco', 'state', 'link-workspace.json');
  const make = () => {
    const actions = [];
    return createLinkWorkspace({ file: grant, root: () => root,
      queue: a => actions.push(a), find: id => actions.find(a => a.id === id) });
  };
  return { root, grant, make, ledger: path.join(path.dirname(grant), 'link-receipts.jsonl') };
}

test('durable receipt survives restart: same DONE, hash, mandateId and bytes', t => {
  const { make, ledger } = durableBuild(t);
  const ws = make();
  const mandate = ws.setMandate({ purpose: 'Durable receipt proof', scope: ['read', 'write'] });
  const done = ws.proposeWrite({ path: 'proof.txt', content: 'secret-body\n', chat: 'Meta Muse' });
  assert.equal(done.status, 'DONE');
  // Restart: a fresh runtime with an empty in-memory action list.
  const restarted = make();
  const receipt = restarted.status(done.actionId);
  assert.equal(receipt.status, 'DONE');
  assert.equal(receipt.verified, true);
  assert.equal(receipt.afterHash, done.sha256);
  assert.equal(receipt.mandateId, mandate.mandateId);
  assert.equal(receipt.bytes, done.bytes);
  const projected = projectLinkReceipts(restarted.receiptActions(), id => restarted.status(id));
  assert.equal(projected[0].actionId, done.actionId);
  assert.equal(projected[0].sha256, done.sha256);
  assert.equal(projected[0].mandateId, mandate.mandateId);
  const ledgerText = fs.readFileSync(ledger, 'utf8');
  assert.equal(ledgerText.includes('secret-body'), false, 'no file content in the ledger');
  assert.equal(ledgerText.includes(os.tmpdir()), false, 'no full path in the ledger');
});

test('mission update is persisted: RUNNING becomes the executed receipt after restart', t => {
  const { make } = durableBuild(t);
  const ws = make();
  ws.setAccess('act');
  ws.startMission({ goal: 'Durable mission receipt proof' });
  const running = ws.proposeWrite({ path: 'mission.txt', content: 'mission-body\n', chat: 'ChatGPT' });
  assert.equal(running.status, 'RUNNING');
  // Host execution mutates the action, then records the update (server onMissionAction).
  const action = ws.receiptActions().find(a => a.id === running.actionId);
  action.status = 'executed';
  action.result = { success: true, beforeHash: null, afterHash: hash, bytes: 209, independentlyReadBack: true };
  ws.recordReceipt(action);
  const receipt = make().status(running.actionId);
  assert.equal(receipt.status, 'DONE');
  assert.equal(receipt.verified, true);
  assert.equal(receipt.missionId, running.mission.id);
  assert.equal(receipt.afterHash, hash);
});

test('broken line, broken status and missing fields are UNKNOWN/missing, never green', t => {
  const { make, ledger } = durableBuild(t);
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  fs.writeFileSync(ledger, [
    'not json at all',
    JSON.stringify({ id: 'action-broken', source: 'link-assistant', type: 'file_write', status: 'weird-state',
      targetFilePath: '/private/place/proof.txt', newContent: 'secret-new', result: { success: true } }),
    JSON.stringify({ id: 'action-missing', source: 'link-assistant', type: 'file_write', status: 'executed',
      result: { success: true, independentlyReadBack: true } }),
    '',
  ].join('\n'));
  const ws = make();
  const broken = ws.status('action-broken');
  assert.equal(broken.status, 'UNKNOWN');
  assert.equal(broken.verified, false);
  const missing = ws.status('action-missing');
  assert.equal(missing.status, 'UNKNOWN', 'executed without hash/bytes is not verified');
  assert.equal(missing.verified, false);
  assert.equal(missing.mandateId, undefined);
  const projected = projectLinkReceipts(ws.receiptActions(), id => ws.status(id));
  for (const receipt of projected) {
    assert.equal(receipt.verified, false);
    assert.equal(receipt.sha256, null);
    assert.equal(receipt.mandateId, null);
  }
  assert.equal(JSON.stringify(projected).includes('secret'), false);
  assert.equal(JSON.stringify(projected).includes('/private'), false);
});

test('sanitize drops content, full paths and command output', () => {
  const record = sanitizeLinkReceipt({ id: 'action-9', source: 'link-assistant', type: 'named_command',
    status: 'executed', label: 'ran git_status', command: 'git_status', fullPath: 'C:/private/x.txt',
    targetFilePath: 'C:/private/x.txt', currentCode: 'secret-old', newContent: 'secret-new',
    missionGoal: 'secret goal', result: { success: true, exitCode: 0, output: 'secret-output' } });
  const text = JSON.stringify(record);
  assert.equal(text.includes('secret'), false);
  assert.equal(text.includes('C:/private'), false);
  assert.equal(record.targetFilePath, 'x.txt');
  assert.equal(record.result.exitCode, 0);
  const store = createLinkReceiptStore(path.join(os.tmpdir(), `jaco-ledger-missing-${Date.now()}.jsonl`));
  assert.equal(store.get('action-9'), null);
});

test('an early receipt is still found after a restart, however many receipts came after it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-receipts-'));
  const file = path.join(dir, 'link-receipts.jsonl');
  const early = { id: 'action-1797385334688-df08fcec', source: 'link-assistant', type: 'file_write', status: 'executed', mandateId: 'mandate-early',
    targetFilePath: 'muse-mandatprov-20261216.txt', result: { success: true, afterHash: hash, bytes: 209, independentlyReadBack: true } };
  const store = createLinkReceiptStore(file);
  store.append(early);
  for (let i = 0; i < 1500; i++) {
    const later = { id: `action-17975${String(i).padStart(8, '0')}-aaaaaaaa`, source: 'link-assistant', type: 'process_kill', status: 'approved' };
    store.append(later); store.append({ ...later, status: 'executed' });
  }
  const reopened = createLinkReceiptStore(file);
  assert.equal(reopened.get(early.id)?.mandateId, 'mandate-early', 'the old receipt answers after a restart');
  assert.equal(reopened.list().length, 1501);
  const compactedLines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length;
  assert.ok(compactedLines <= 1501 * 3, 'superseded status lines do not grow the ledger without bound');
  assert.equal(createLinkReceiptStore(file).get(early.id)?.mandateId, 'mandate-early', 'compaction keeps every receipt');
});

test('a torn final ledger line cannot consume the next valid receipt after restart', t => {
  const { make, ledger } = durableBuild(t);
  const ws = make();
  ws.setMandate({purpose:'synthetic restart proof',scope:['read','write']});
  const first = ws.proposeWrite({path:'first.txt',content:'one'});
  fs.appendFileSync(ledger,'{"id":"action-partial"');
  const reopened = make();
  const second = reopened.proposeWrite({path:'second.txt',content:'two'});
  assert.equal(second.verified,true);
  const again=make();
  assert.equal(again.status(first.actionId).afterHash,first.sha256);
  assert.equal(again.status(second.actionId).afterHash,second.sha256);
  assert.throws(()=>again.status('action-partial'),/NOT_FOUND/);
});
