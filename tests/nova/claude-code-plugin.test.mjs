import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VERIFIED_TOOLS } from '../../site/jacocode.com/mcp-gateway.mjs';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

test('the Claude Code marketplace points at the JACO plugin and its MCP server', () => {
  const [entry] = JSON.parse(read('.claude-plugin/marketplace.json')).plugins;
  const plugin = JSON.parse(read('plugins/jaco/.claude-plugin/plugin.json'));
  assert.equal(entry.source, './plugins/jaco');
  assert.equal(entry.name, plugin.name);
  assert.doesNotMatch(plugin.license, /MIT/);
  assert.equal(JSON.parse(read('plugins/jaco/.mcp.json')).mcpServers.jaco.url, 'https://jacocode.com/mcp');
});

test('the plugin skill only names tools that the server lists', () => {
  const named = read('plugins/jaco/skills/jaco-harness/SKILL.md').match(/jaco_[a-z_]+/g);
  for (const name of named) assert.ok(VERIFIED_TOOLS.includes(name), name);
});
