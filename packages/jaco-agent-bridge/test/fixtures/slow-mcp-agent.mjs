// MCP stdio server for bridge tests whose only tool `wait` never answers within a test (60 s).
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'slow-agent', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: 'wait', description: 'Hangs.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }],
}));
server.setRequestHandler(CallToolRequestSchema, async () => {
  await new Promise((r) => setTimeout(r, 60_000));
  return { content: [{ type: 'text', text: 'late' }] };
});
await server.connect(new StdioServerTransport());
