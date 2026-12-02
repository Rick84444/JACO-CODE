import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpMcpClient } from '../../runtime/src/server/mcp/httpMcpClient.mjs';

const serverAnswering = (version, seen = []) => async (_url, options) => {
  const body = JSON.parse(options.body);
  seen.push(options.headers['MCP-Protocol-Version'] || options.headers['mcp-protocol-version'] || null);
  if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
  if (body.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: version } });
  return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'list_customers', annotations: { readOnlyHint: true } }] } });
};

test('HTTP MCP accepts a server that negotiates the 2025-11-25 revision', async () => {
  const seen = [];
  const client = new HttpMcpClient('fixture', { url: 'https://example.org/mcp' }, { env: {}, fetchImpl: serverAnswering('2025-11-25', seen) });
  await client.start();
  assert.equal(client.initialized, true);
  assert.equal(client.tools.length, 1);
  assert.equal(client.protocol, '2025-11-25');
});

test('HTTP MCP still refuses an unknown protocol revision', async () => {
  const client = new HttpMcpClient('fixture', { url: 'https://example.org/mcp' }, { env: {}, fetchImpl: serverAnswering('2099-01-01') });
  await assert.rejects(() => client.start(), /MCP_PROTOCOL_UNSUPPORTED/);
});
