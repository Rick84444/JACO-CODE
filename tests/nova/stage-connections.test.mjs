import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { approvalHref, toolConnection } from '../../runtime/operator-stage/connections.mjs';
import { STAGE_FILES } from '../../runtime/scripts/build-operator-stage.mjs';

const cloud = { id: 'render', transport: 'http', credentialConfigured: true, catalogMatch: true, status: 'STOPPED' };
const editor = { id: 'editor', transport: 'stdio', builtIn: true, status: 'STOPPED' };

test('only observed preset connectors with approved local configuration can be started', () => {
  assert.equal(toolConnection('render', [cloud], true).canStart, true);
  assert.equal(toolConnection('editor', [editor], true).canStart, true);
  for (const [id, rows, observed] of [
    ['render', [cloud], false], ['render', [], true],
    ['render', [{ ...cloud, credentialConfigured: false }], true],
    ['render', [{ ...cloud, catalogMatch: false }], true],
    ['render', [{ ...cloud, agentAccess: 'off' }], true],
    ['editor', [{ ...editor, builtIn: false }], true],
    ['random', [{ ...cloud, id: 'random' }], true],
  ]) assert.equal(toolConnection(id, rows, observed).canStart, false);
});

test('tool discovery is distinct from execution', () => {
  const snapshot = [{ ...cloud, status: 'READY', tools: [{ name: 'list_workspaces' }] }];
  assert.deepEqual(toolConnection('render', snapshot, true), { label: '1 verktyg hittade', canStart: false });
});

test('expired, missing, or untrusted approval links are never presented', () => {
  const approves = { approvalUrl: 'https://jacocode.com/link/connect.html?code=' + 'a'.repeat(20), expiresAt: new Date(Date.now()+60_000).toISOString() };
  assert.equal(approvalHref(approves), approves.approvalUrl);
  for (const invalid of [
    null, { ...approves, expiresAt: 'invalid' }, { ...approves, expiresAt: '2000-01-01' },
    { ...approves, approvalUrl: approves.approvalUrl.replace('jacocode.com', 'other.example') },
    { ...approves, approvalUrl: approves.approvalUrl + '&redirect=https://other.example/' },
    { ...approves, approvalUrl: approves.approvalUrl.replace('connect.html', 'remote.html') },
  ]) assert.equal(approvalHref(invalid), null);
});

test('the canonical stage and released stage use the same local-only panel asset and destinations', () => {
  const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  const html = read('../../runtime/operator-stage/index.html');
  assert.match(html, /id="connectionsLauncher" aria-haspopup="dialog"/);
  assert.match(html, /<dialog id="connectionsDialog"/);
  assert.match(html, /href="https:\/\/jacocode\.com\/link\/remote\.html"/);
  assert.match(html, /href="https:\/\/jacocode\.com\/cloud"/);
  assert.match(html, /href="\/ide\?view=code"/);
  assert.match(html, /href="\/ide\?view=connections"/);
  assert.equal(STAGE_FILES['stage-connections.mjs'], 'operator-stage/connections.mjs');
  assert.match(read('../../runtime/operator-stage/stage.js'), /initConnections\(document\)/);
});
