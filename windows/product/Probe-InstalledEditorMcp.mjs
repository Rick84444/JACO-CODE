// CI only: prove that the installed Editor MCP process can read the disposable user's real project.
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const [bundle, fixtureRoot, runtimePort, workplacePort] = process.argv.slice(2);
const port = value => {
  assert.match(value, /^\d{1,5}$/);
  assert.ok(Number(value) > 0 && Number(value) <= 65535);
  return Number(value);
};
assert.ok(path.isAbsolute(bundle) && path.isAbsolute(fixtureRoot));
const protocolVersion = '2025-06-18';
const requests = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'JACO Windows Setup CI', version: '1' } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'project', arguments: {} } },
];
const { error, status, stdout } = spawnSync(process.execPath, [bundle], {
  cwd: fixtureRoot,
  windowsHide: true,
  timeout: 20_000,
  maxBuffer: 64 * 1024,
  encoding: 'utf8',
  input: requests.map(value => JSON.stringify(value)).join('\n') + '\n',
  env: {
    // Only the disposable token's two fixed loopback services; no inherited provider credentials.
    SystemRoot: process.env.SystemRoot,
    JACO_RUNTIME_URL: 'http://127.0.0.1:' + port(runtimePort),
    JACO_WORKPLACE_URL: 'http://127.0.0.1:' + port(workplacePort),
  },
});
assert.ok(!error, 'INSTALLED_EDITOR_MCP_SUBPROCESS_FAILED');
assert.equal(status, 0, 'INSTALLED_EDITOR_MCP_EXIT_FAILED');
const replies = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
assert.equal(replies.length, 2, 'INSTALLED_EDITOR_MCP_REPLY_COUNT');
const [init, projectReply] = replies;
assert.equal(init.jsonrpc, '2.0');
assert.equal(init.id, 1);
assert.equal(init.result?.serverInfo?.name, 'jaco-editor');
assert.equal(init.result.protocolVersion, protocolVersion);
assert.equal(projectReply.jsonrpc, '2.0');
assert.equal(projectReply.id, 2);
assert.ok(!projectReply.result?.isError, 'INSTALLED_EDITOR_MCP_PROJECT_ERROR');
const project = JSON.parse(projectReply.result.content[0].text);
assert.equal(project.success, true);
assert.ok(path.relative(fixtureRoot, project.root) === '', 'INSTALLED_EDITOR_MCP_WRONG_FIXTURE_ROOT');
console.log('standard-user-editor-mcp-initialize-project-ok');
