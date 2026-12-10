// Adapters to the developer's own agent: an MCP server over stdio, or a local (loopback-only) HTTP endpoint.
// Both expose { describe() -> {tools}, run(task, {signal, timeoutMs}) -> {ok, output}, close() }.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Splits a command line into argv. Quotes group words; backslashes are literal (Windows paths).
export function splitCommand(line) {
  const out = [];
  let cur = '', quote = null, has = false;
  for (const ch of String(line)) {
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
    if (/\s/.test(ch)) { if (has || cur) { out.push(cur); cur = ''; has = false; } continue; }
    cur += ch;
  }
  if (quote) throw new Error('MCP_COMMAND_UNTERMINATED_QUOTE');
  if (has || cur) out.push(cur);
  if (out.length === 0) throw new Error('MCP_COMMAND_EMPTY');
  return out;
}

// The tool's single string argument: the only string property, or the only required string property.
function stringArgument(tool) {
  const props = tool?.inputSchema?.properties || {};
  const strings = Object.keys(props).filter((k) => props[k]?.type === 'string');
  if (strings.length === 1) return strings[0];
  const required = (tool?.inputSchema?.required || []).filter((k) => strings.includes(k));
  if (required.length === 1) return required[0];
  throw new Error('TOOL_INPUT_UNSUPPORTED');
}

export function createMcpAdapter(command, { tool: toolName } = {}) {
  const [cmd, ...args] = splitCommand(command);
  let client = null, connecting = null, chosen = null;

  async function connect() {
    if (client) return client;
    connecting ??= (async () => {
      // The developer's agent runs with the developer's own environment (its model keys stay on this computer).
      const transport = new StdioClientTransport({ command: cmd, args, env: { ...process.env }, stderr: 'inherit' });
      const c = new Client({ name: 'jaco-agent-bridge', version: '0.1.0' });
      await c.connect(transport);
      client = c;
      return c;
    })();
    try { return await connecting; } finally { connecting = null; }
  }

  async function listTools() {
    const c = await connect();
    const { tools = [] } = await c.listTools();
    return tools;
  }

  async function pick() {
    if (chosen) return chosen;
    const tools = await listTools();
    let t;
    if (toolName) t = tools.find((x) => x.name === toolName);
    else if (tools.length === 1) t = tools[0];
    else throw new Error('TOOL_REQUIRED');
    if (!t) throw new Error('TOOL_NOT_FOUND');
    chosen = { tool: t, arg: stringArgument(t) };
    return chosen;
  }

  return {
    kind: 'mcp',
    async describe() {
      const { tool } = await pick();
      return { tools: await listTools(), tool: { name: tool.name, description: tool.description || '' } };
    },
    async run(task, { signal, timeoutMs } = {}) {
      const { tool, arg } = await pick();
      // The job's remaining time bounds the call; resetTimeoutOnProgress stays off so progress cannot extend it.
      const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 24 * 3600_000;
      const res = await client.callTool({ name: tool.name, arguments: { [arg]: task } }, undefined, { signal, timeout });
      const output = (res.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      return { ok: res.isError !== true, output };
    },
    async close() {
      // A connection still being set up is awaited, so its child process is not left running.
      if (connecting) await connecting.catch(() => {});
      const c = client; client = null;
      if (c) await c.close().catch(() => {});
    },
  };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function createHttpAdapter(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('HTTP_URL_NOT_LOOPBACK'); }
  if (!['http:', 'https:'].includes(u.protocol) || !LOOPBACK.has(u.hostname) || u.username || u.password) throw new Error('HTTP_URL_NOT_LOOPBACK');
  const target = u.href;
  return {
    kind: 'http',
    async describe() {
      return { tools: [{ name: 'task', description: 'Local HTTP agent endpoint' }], tool: { name: 'task', description: '' } };
    },
    async run(task, { signal, timeoutMs } = {}) {
      const signals = [signal, Number.isFinite(timeoutMs) && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : null].filter(Boolean);
      // redirect:'error' keeps the request on loopback.
      const res = await fetch(target, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task }), redirect: 'error',
        signal: signals.length ? AbortSignal.any(signals) : undefined,
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body || typeof body.ok !== 'boolean' || typeof body.output !== 'string') {
        return { ok: false, output: `AGENT_RESPONSE_INVALID: HTTP ${res.status}` };
      }
      return { ok: body.ok, output: body.output };
    },
    async close() {},
  };
}
