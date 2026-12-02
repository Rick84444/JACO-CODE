// JACO Shell: bounded commands in one folder, as an MCP server (agents/lib/safe-shell.mjs holds the rules).
// It runs on the device that owns the workspace, started by JACO's MCP host (a phone in Termux, a computer),
// so an agent that works through that device can build and test there, like on Windows, without a shell
// that interprets anything.
//   shell_info   read only: the workspace, the programs, the limits
//   shell_read   read only: look around (ls, cat, grep, git status/diff/log ...); anything that changes is refused
//   shell_run    write: build, test, edit, commit (git add/commit, npm test, node script.js ...)
// The built-in server defaults to write. Explicit operator read/off/deny settings and mission scope still apply.
// Destructive uses and git push need the operator's environment switches as well.
//
//   JACO_SHELL_WORKSPACE=<folder> node tools/jaco-shell-mcp.mjs      stdio (newline-delimited JSON-RPC)
import readline from 'node:readline';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SafeShell } from '../../agents/lib/safe-shell.mjs';

const workspace = path.resolve(process.env.JACO_SHELL_WORKSPACE || process.env.JACO_WORKSPACE_ROOT || process.cwd());
const shell = new SafeShell({ workspace });
const text = value => JSON.stringify(value, null, 2);
const argSchema = { terminal: { type: 'string', maxLength: 24, description: 'name of the terminal this runs in, for example "build" or "git". Each name keeps its own working folder, and the operator sees one window per name. Use separate names for separate tasks.' }, command: { type: 'string', description: 'the program, e.g. "git", or the whole command as one string, e.g. "git status --short" (no shell: pipes, ; && and $() are refused)' }, args: { type: 'array', items: { type: 'string' }, description: 'its arguments, one string each' }, cwd: { type: 'string', description: 'folder inside the workspace (default: the workspace)' } };

const TOOLS = [
  { name: 'shell_info', readOnly: true, description: 'Discover actual installed executables on the local host, the bounded shell policy list, and limits. Search by executable name or purpose; returns known uses, argument examples and execution route for PowerShell, Python, Node, Git and other tools. No commands run. Read only.',
    inputSchema: { type: 'object', properties: {query:{type:'string',maxLength:64},limit:{type:'integer',minimum:1,maximum:300}} }, run: async args => shell.info(args) },
  { name: 'shell_read', readOnly: true, description: 'Run a read-only command in the workspace: ls, cat, head, tail, wc, grep, find, stat, du, file, pwd, uname, df, git status/diff/log/show/blame/ls-files, npm ls and exact version probes: node/npm/git/python --version, rg/tree-sitter/docker/dotnet/ollama --version, go version. Use shell_info for discovery; version success is not a service, parser or debugger readiness check. Anything that would change something is refused. Returns stdout, stderr, exit code, timing.',
    inputSchema: { type: 'object', properties: { ...argSchema, timeoutSeconds: { type: 'number' } }, required: ['command'] },
    run: args => shell.run({ ...args, mode: 'read' }) },
  { name: 'shell_run', readOnly: false, description: 'Run a command that may change the workspace: git add/commit/switch/merge/fetch, npm test / run <script> / ci, node or python3 <script in the workspace>, and in the Aura runtime bash, PowerShell, python, py and node with inline code, mkdir, touch, cp, mv, rm (single files). Runs the project\'s own code, so it needs write access to this server. Recursive rm, git reset/clean/push and branch deletion are refused unless the operator enabled them. Returns stdout, stderr, exit code, timing.',
    inputSchema: { type: 'object', properties: { ...argSchema, timeoutSeconds: { type: 'number', description: 'default 30, at most 300' } }, required: ['command'] },
    run: args => shell.run({ ...args, mode: 'write' }) },
];

export async function handle(msg, impl = shell) {
  if (msg?.id === undefined) return null;
  const reply = result => ({ jsonrpc: '2.0', id: msg.id, result });
  if (msg.method === 'initialize') return reply({ protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'jaco-shell', version: '1.0.0' } });
  if (msg.method === 'tools/list') return reply({ tools: TOOLS.map(({ run, readOnly, ...t }) => ({ ...t, annotations: { readOnlyHint: Boolean(readOnly), destructiveHint: !readOnly } })) });
  if (msg.method === 'tools/call') {
    const tool = TOOLS.find(t => t.name === msg.params?.name);
    if (!tool) return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `unknown tool ${msg.params?.name}` } };
    try {
      const result = await tool.run(msg.params?.arguments || {});
      // Command failure is a tool-level error with its real output, not a JSON-RPC protocol error.
      return reply({ content: [{ type: 'text', text: text(result) }], ...(result?.refused || result?.ok === false ? { isError: true } : {}) });
    } catch (error) { return reply({ isError: true, content: [{ type: 'text', text: String(error?.message || error).split('\n')[0].slice(0, 300) }] }); }
  }
  if (msg.method === 'ping') return reply({});
  return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } };
}
export { TOOLS };

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const send = message => process.stdout.write(JSON.stringify(message) + '\n');
  readline.createInterface({ input: process.stdin }).on('line', async line => {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    const out = await handle(msg);
    if (out) send(out);
  });
}
