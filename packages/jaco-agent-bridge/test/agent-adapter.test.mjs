import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMcpAdapter, createHttpAdapter, splitCommand } from '../src/agent-adapter.mjs';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'echo-mcp-agent.mjs');

test('MCP adapter lists tools and runs the only tool with the task text', async () => {
  const a = createMcpAdapter(`"${process.execPath}" "${FIXTURE}"`);
  try {
    const { tools } = await a.describe();
    assert.deepEqual(tools.map((t) => t.name), ['echo']);
    assert.deepEqual(await a.run('ping'), { ok: true, output: 'echo: ping' });
  } finally { await a.close(); }
});

test('MCP adapter refuses an unknown tool name', async () => {
  const a = createMcpAdapter(`"${process.execPath}" "${FIXTURE}"`, { tool: 'nope' });
  try { await assert.rejects(a.describe(), /TOOL_NOT_FOUND/); } finally { await a.close(); }
});

test('splitCommand keeps quoted Windows paths intact', () => {
  assert.deepEqual(splitCommand('"C:\\Program Files\\node.exe" agent.mjs --flag "a b"'), ['C:\\Program Files\\node.exe', 'agent.mjs', '--flag', 'a b']);
  assert.deepEqual(splitCommand("python -m 'my agent'"), ['python', '-m', 'my agent']);
});

test('HTTP adapter accepts only loopback URLs', () => {
  for (const url of ['http://example.com/run', 'http://192.0.2.5:8080/run', 'https://agent.example/x', 'ftp://127.0.0.1/x', 'http://127.0.0.1.example.com/x']) {
    assert.throws(() => createHttpAdapter(url), /HTTP_URL_NOT_LOOPBACK/, url);
  }
  for (const url of ['http://127.0.0.1:9000/run', 'http://localhost:9000/run', 'http://[::1]:9000/run']) createHttpAdapter(url);
});

test('HTTP adapter posts {task} and returns {ok, output}', async () => {
  const seen = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push(JSON.parse(body));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, output: 'done' }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const a = createHttpAdapter(`http://127.0.0.1:${server.address().port}/run`);
    assert.deepEqual(await a.run('task text'), { ok: true, output: 'done' });
    assert.deepEqual(seen, [{ task: 'task text' }]);
  } finally { server.close(); }
});

test('HTTP adapter gives up at the remaining job time', async () => {
  const server = createServer(() => { /* never answers */ });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const a = createHttpAdapter(`http://127.0.0.1:${server.address().port}/run`);
    const t0 = Date.now();
    await assert.rejects(a.run('task', { timeoutMs: 200 }));
    assert.ok(Date.now() - t0 < 3000);
  } finally { server.closeAllConnections(); server.close(); }
});
