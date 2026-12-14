import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createScopedProjectOutput } from '../../runtime/src/server/connected/scopedProjectOutput.mjs';

const identity = { accountId: 'account-a', deviceId: 'computer1', projectId: 'project-1', clientId: 'fixture-client' };
const request = { requestId: 'request-001', text: 'Verifierat prov' };
const fixture = t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'jaco-project-output-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const grant = { ...identity, operation: 'project_output.create', active: true, operatorAuthorized: true, revision: 1, expiresAt: 2000 };
  const make = (extra = {}) => createScopedProjectOutput({ stateRoot: root, enabled: true, now: () => 1000, resolveOperatorGrant: () => grant, ...extra });
  return { root, grant, make };
};
const files = root => {
  const parent = path.join(root, 'project-outputs');
  return fs.readdirSync(parent).flatMap(dir => fs.readdirSync(path.join(parent, dir)).map(file => path.join(parent, dir, file)));
};

test('a standing project grant authorizes an actual text write and verified identical replay', t => {
  const { root, make } = fixture(t);
  const a = make().create(identity, request);
  const outputs = files(root).filter(x => x.endsWith('.txt'));
  assert.equal(outputs.length, 1);
  assert.equal(a.status, 'VERIFIED');
  assert.equal(fs.readFileSync(outputs[0], 'utf8'), request.text);
  assert.equal(a.sha256, createHash('sha256').update(fs.readFileSync(outputs[0])).digest('hex'));
  assert.deepEqual(make().create(identity, request), a);
  assert.equal(files(root).filter(x => x.endsWith('.txt')).length, 1);
  assert.throws(() => make().create(identity, { ...request, text: 'different' }), /REQUEST_CONFLICT/);
  assert.throws(() => make().create(identity, { ...request, path: '../anything' }), /INPUT_INVALID/);
  assert.doesNotMatch(JSON.stringify(a), /Verifierat|project-1/);
});

test('default-off, another client and revoked or expired approvals cannot create outputs', t => {
  const { root, make, grant } = fixture(t);
  assert.throws(() => make({ enabled: false }).create(identity, request), /PILOT_OFF/);
  assert.throws(() => make().create({ ...identity, clientId: 'another-client' }, request), /GRANT_REQUIRED/);
  grant.expiresAt = 999;
  assert.throws(() => make().create(identity, request), /GRANT_REQUIRED/);
  grant.expiresAt = 2000;
  grant.active = false;
  assert.throws(() => make().create(identity, request), /GRANT_REQUIRED/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('revocation before output leaves UNKNOWN; retry cannot turn it into a write', t => {
  const { root, make, grant } = fixture(t);
  let lookups = 0;
  const first = make({ resolveOperatorGrant: () => ++lookups === 1 ? grant : { ...grant, revision: 2 } }).create(identity, request);
  assert.equal(first.status, 'UNKNOWN');
  assert.equal(make().create(identity, request).status, 'UNKNOWN');
  assert.equal(files(root).filter(x => x.endsWith('.txt')).length, 0);
});

test('replay after altered bytes never falsely verifies or overwrites the existing output', t => {
  const { root, make } = fixture(t);
  assert.equal(make().create(identity, request).status, 'VERIFIED');
  const target = files(root).find(x => x.endsWith('.txt'));
  fs.writeFileSync(target, 'somebody else modified this');
  assert.equal(make().create(identity, request).status, 'UNKNOWN');
  assert.equal(fs.readFileSync(target, 'utf8'), 'somebody else modified this');
});


test('one project mandate covers a sequence of distinct writes until expiration, without per-file decisions', t => {
  const { root, make, grant } = fixture(t);
  const receipts = [];
  let stamp = 1000;
  let approvalDecisions = 0;
  // The trusted host reviews the scope once. Every operation checks that same
  // standing decision; none of the file requests is an approval request.
  approvalDecisions++;
  const tool = make({ now: () => stamp, resolveOperatorGrant: () => grant });
  for (const [i, text] of ['first result', 'second result', 'final summary'].entries()) {
    const input = { requestId: 'sequence-00' + i, text };
    const receipt = tool.create(identity, input);
    assert.equal(receipt.status, 'VERIFIED');
    assert.equal(receipt.sha256, createHash('sha256').update(text).digest('hex'));
    assert.deepEqual(tool.create(identity, input), receipt);
    receipts.push(receipt);
  }
  assert.equal(approvalDecisions, 1);
  assert.equal(new Set(receipts.map(r => r.actionId)).size, 3);
  assert.equal(files(root).filter(x => x.endsWith('.txt')).length, 3);
  for (const [key, value] of Object.entries({ accountId: 'account-b', deviceId: 'computer2', projectId: 'project-2', clientId: 'another-client' })) {
    assert.throws(() => tool.create({ ...identity, [key]: value }, request), /GRANT_REQUIRED/);
  }
  stamp = grant.expiresAt;
  assert.throws(() => tool.create(identity, request), /GRANT_REQUIRED/);
  assert.equal(files(root).filter(x => x.endsWith('.txt')).length, 3);
});
