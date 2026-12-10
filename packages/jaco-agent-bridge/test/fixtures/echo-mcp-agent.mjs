// Tiny MCP stdio server for bridge tests: one tool `echo` that returns its text argument.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'echo-agent', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: 'echo',
    description: 'Returns the text it is given.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  }],
}));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name !== 'echo') return { isError: true, content: [{ type: 'text', text: 'UNKNOWN_TOOL' }] };
  return { content: [{ type: 'text', text: `echo: ${req.params.arguments?.text ?? ''}` }] };
});
await server.connect(new StdioServerTransport());
