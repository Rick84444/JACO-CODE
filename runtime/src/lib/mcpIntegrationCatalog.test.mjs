import test from 'node:test';
import assert from 'node:assert/strict';
import { MCP_INTEGRATION_CATALOG, GUIDED_MCP_PROBES, guidedMcpPreset } from './mcpIntegrationCatalog.mjs';

test('Render is not offered as a provider; Cloudflare is the cloud path', () => {
  assert.equal(MCP_INTEGRATION_CATALOG.some(p => p.id === 'render' || /render\.com/.test(p.target)), false);
  assert.equal(Object.hasOwn(GUIDED_MCP_PROBES, 'render'), false);
  assert.equal(guidedMcpPreset('render'), null);
  assert.equal(MCP_INTEGRATION_CATALOG.some(p => p.id === 'cloudflare-api'), true);
});
