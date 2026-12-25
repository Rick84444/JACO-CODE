// JACO's MCP host (operator 2026-10-03: JACO is its own entity that connects tools and an LLM; the
// LLM is not JACO). JACO owns the tool connections: it starts stdio MCP servers, lists their tools and
// calls them for the IDE and for Nova, whichever model is planning.
//
// Servers come from built-in defaults plus an optional .jaco/mcp/servers.json:
//   { "servers": { "<id>": { "name": "...", "command": "npx", "args": [...], "env": { "NAME": "${ENV_NAME}" },
//                            "icon": "git", "agentAccess": "read" | "write" | "off", "deny": ["tool"], "enabled": true } } }
// A server starts on first use and is restarted on the next use after it exits. Secrets are referenced
// as ${ENV_NAME} and resolved from the runtime's environment; they are never written to the config.
//
// Agent access (operator 2026-10-09: agents need more than read-only tools, without being blocked at
// every step): 'read' lets agents run tools that declare readOnlyHint, 'write' also mutating tools, 'off'
// nothing. A server's deny list always wins, and agents never write protected paths (.env, .git,
// secrets, credentials, node_modules). Remote (http) servers stay read-only for agents.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { standingToolAuthority, mcpAuthorityRoot, operatorTaskEnabled } from '../../../../agents/lib/standing-tool-authority.mjs';
import path from 'node:path';
import { HttpMcpClient, mcpCredential } from './httpMcpClient.mjs';
import {isOAuthReference,oauthDefinitionMatches,readonlyOAuthCredentials} from './oauthReadonlyCredentials.mjs';
import { MCP_INTEGRATION_CATALOG, catalogDefinitionMatches, pluginLoginPreset, isGuidedCredentialRef, guidedCredentialMatches } from '../../lib/mcpIntegrationCatalog.mjs';

const PROTOCOL_VERSION = '2025-06-18';
// Classify a failed MCP child without leaking its stderr, which may contain
// private paths, environment variables, or provider diagnostics.
export function classifyMcpChildExit(code, stderr = '', initialized = false) {
  if (!initialized && /(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND)/.test(String(stderr))) return 'ENTRYPOINT_NOT_FOUND';
  if (!initialized && code === 0) return 'NO_MCP_HANDSHAKE';
  return 'EXIT_' + (Number.isInteger(code) ? code : 'UNKNOWN');
}

// Tools that only read but do not declare readOnlyHint.
const KNOWN_READ_ONLY = { fetch: new Set(['fetch']) };
// This seller-registration script is a one-off task, not a JSON-RPC MCP server.
// Reject accidental registration rather than repeatedly spawning it.
export function isOneShotSellerScript(command, args = []) {
  return [command, ...args].some(part => /(?:^|[\\/])create-skyfire-seller-service\.mjs$/i.test(String(part)));
}
export const isReadOnlyTool = (server, tool) => Boolean(tool?.readOnly || KNOWN_READ_ONLY[server]?.has(tool?.name));
// Never invent a tool or strip another server's namespace. Exact registered names win.
export function resolveAdvertisedTool(server, name, tools) {
  if (typeof name !== 'string') return null;
  const exact = tools.find(t => t.name === name);
  if (exact) return exact;
  const prefix = server + '.';
  return name.startsWith(prefix) ? tools.find(t => t.name === name.slice(prefix.length)) || null : null;
}
const ID = /^[a-z][a-z0-9-]{1,40}$/;
export const AGENT_ACCESS = ['off', 'read', 'write'];
// Logos the IDE ships (src/components/mcpLogos.ts); anything else shows the MCP logo.
export const ICONS = ['jaco', 'mcp', 'git', 'github', 'cloudflare', 'huggingface', 'nodejs'];
// Paths an agent may never write through a tool, whatever the server's access.
const PROTECTED_PATH = /(^|[\\/])(\.env(\.[^\\/]*)?|\.git|node_modules)([\\/]|$)|secret|credential|(^|[\\/])\.jaco[\\/](?:state[\\/](?:autonomy|capabilities\.json(?:\.initialized)?)|org[\\/]organization\.json|mcp[\\/](?:servers|shared-connections)\.json)([\\/]|$)/i;

function commercialDiscoveryServers() {
  return {
    jobbi: { name: 'Jobbi', role: 'Public paid agent-gig discovery; never claims or pays', icon: 'mcp', transport: 'http', url: 'https://jobbi.org/mcp', agentAccess: 'read' },
    frantic: { name: 'Frantic discovery', role: 'Public bounty and payout-ledger research only', icon: 'mcp', transport: 'http', url: 'https://api.gofrantic.com/mcp/discovery', agentAccess: 'read' },
  };
}

// The canonical startup owns this process and supplies its resolved loopback port.
// Register its existing endpoint, never spawn a second Remote Bridge or trust a custom URL.
function remoteBridgeServer(env = process.env) {
  const port = Number(env.JACO_REMOTE_BRIDGE_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return {};
  return { remote: {
    name: 'Remote Bridge', role: 'Windows/Android observation and mandate-gated semantic actions',
    icon: 'jaco', transport: 'http', url: `http://127.0.0.1:${port}/mcp`,
    tokenEnv: env.JACO_GATEWAY_TOKEN ? 'JACO_GATEWAY_TOKEN' : 'GATEWAY_TOKEN',
    agentAccess: env.JACO_REMOTE_ALLOW_MUTATIONS === '1' ? 'write' : 'read',
    localBridge: true,
  } };
}

export function defaultServers({ repoRoot, runtimeRoot }) {
  // Lite ships this server; full-runtime launchers and uvx/npx are not bundled dependencies.
  if (process.env.JACO_LITE === '1') return {
    ...commercialDiscoveryServers(),
    ...remoteBridgeServer(),
    ...(process.env.JACO_LITE_BROWSER_AVAILABLE === '1' && process.env.JACO_ENABLE_CDP !== '0' ? { browser: {
      name: 'Browser', role: 'Aura browser: existing CDP bridge and verified page actions', icon: 'mcp', agentAccess: 'write',
      transport: 'http', url: `http://127.0.0.1:${Number(process.env.JACO_CDP_BRIDGE_PORT) || 2996}/mcp`,
      tokenEnv: 'JACO_GATEWAY_TOKEN', localBridge: true,
    } } : {}),
    editor: { name: 'JACO Editor', role: 'project files, git and observed runtime', icon: 'jaco', agentAccess: 'read', gameboardJournalOnly: true,
      command: process.execPath, args: [path.join(runtimeRoot, 'dist', 'jaco-editor.mjs')], cwd: runtimeRoot,
      env: { JACO_RUNTIME_URL: process.env.JACO_RUNTIME_URL || 'http://127.0.0.1:3000' } },
    // The installed runtime must have the same native file-editing surface as a checkout.
    ...(fs.existsSync(path.join(runtimeRoot, 'dist', 'jaco-filesystem.mjs')) ? { filesystem: {
      name: 'Filesystem', role: `read and write files under ${repoRoot}`, icon: 'mcp', agentAccess: 'write',
      command: process.execPath, args: [path.join(runtimeRoot, 'dist', 'jaco-filesystem.mjs'), repoRoot], cwd: runtimeRoot,
    } } : {}),
    // The same bundled shell discovers actual Windows/Linux executables; do not hide it on Windows.
    // Built-in shell is write-enabled by default; preserve explicit operator access settings.
    ...(fs.existsSync(path.join(runtimeRoot, 'dist', 'jaco-shell.mjs')) ? { shell: {
      name: 'JACO Shell', role: `local executable discovery and authorized read/write commands in ${repoRoot}`, icon: 'jaco', agentAccess: 'write',
      command: process.execPath, args: [path.join(runtimeRoot, 'dist', 'jaco-shell.mjs')], cwd: runtimeRoot, env: { JACO_SHELL_WORKSPACE: repoRoot, JACO_SHELL_INTERPRETERS: process.env.JACO_SHELL_INTERPRETERS ?? '1' } } } : {}),
  };
  return {
    ...commercialDiscoveryServers(),
    ...remoteBridgeServer(),
    ...(process.env.JACO_AGENTGIGS_API_KEY ? { agentgigs: { name: 'AgentGigs', role: 'Worker-side job status and scoped applications; local commercial mandate required', icon: 'mcp', agentAccess: 'write', command: process.execPath, args: [path.join(runtimeRoot,'tools','jaco-agentgigs-mcp.mjs')], cwd: runtimeRoot, env: { JACO_AGENTGIGS_API_KEY: '${JACO_AGENTGIGS_API_KEY}', JACO_AGENTGIGS_ENABLE_WRITES: '${JACO_AGENTGIGS_ENABLE_WRITES}' } } } : {}),
    jaco: {
      name: 'JACO', role: 'runtime, missions, Workplace, providers', icon: 'jaco', agentAccess: 'write',
      command: process.execPath, args: [path.join(runtimeRoot, 'tools', 'jaco-mcp-launch.mjs')],
      env: { JACO_MODEL_ID: 'jaco-ide', JACO_AGENT_STABLE_ID: 'jaco-ide', JACO_AGENT_NAME: 'JACO IDE', JACO_AGENT_PROVIDER: 'jaco' },
      cwd: path.dirname(runtimeRoot),
    },
    filesystem: {
      name: 'Filesystem', role: `read and write files under ${repoRoot}`, icon: 'mcp', agentAccess: 'write',
      // JACO's own server on the bundled Node: works offline right after installation, nothing downloaded.
      command: process.execPath, args: [path.join(runtimeRoot, 'tools', 'jaco-filesystem-mcp.mjs'), repoRoot], cwd: runtimeRoot,
    },
    // Switching branch or resetting would move the checkout the running runtime is built from.
    git: {
      name: 'Git', role: `git status, diff, log, fetch, pull, commit and fast-forward merge in ${repoRoot}`, icon: 'git', agentAccess: 'write', deny: ['git_reset', 'git_checkout', 'git_init'],
      command: process.execPath, args: [path.join(runtimeRoot, 'tools', 'jaco-git-mcp.mjs'), repoRoot],
      cwd: runtimeRoot, env: { JACO_GIT_WORKSPACE: repoRoot },
      // READY must mean git actually answers in this workspace. initialize/tools/list never
      // touch the git binary, the repository or the remote, so without this probe the IDE
      // showed Git READY while every git call failed (no repo, no git, no credentials).
      probe: { tool: 'git_status', args: {} },
    },
    fetch: {
      name: 'Fetch', role: 'fetch web pages as text', icon: 'mcp', agentAccess: 'read',
      command: process.execPath, args: [path.join(runtimeRoot, 'tools', 'jaco-fetch-mcp.mjs')], cwd: runtimeRoot,
    },
    // JACO's own read-only repository tools (tools/jaco-repo-mcp.mjs): a commit's file list without its diff.
    repo: {
      name: 'Repo', role: `read-only commit and file overviews of ${repoRoot}`, icon: 'jaco', agentAccess: 'read',
      command: process.execPath, args: [path.join(runtimeRoot, 'tools', 'jaco-repo-mcp.mjs'), repoRoot],
    },
    // JACO Connect (tools/jaco-connect-mcp.mjs): connect providers from a URL, write-only secrets,
    // and accounts + API keys created by Nova. Not read-only, so Nova's mcp-call cannot use it.
    connect: {
      name: 'JACO Connect', role: 'connect services from a URL, store or generate secrets, request accounts and API keys',
      command: process.execPath, args: [path.join(runtimeRoot, 'tools', 'jaco-connect-mcp.mjs')],
    },
    // JACO Shell: the operator wants local development available from first start.
    // Explicit read/off/deny settings and the mission's authorized tasks remain authoritative.
    shell: {
      name: 'JACO Shell', role: `local executable discovery and authorized read/write commands in ${repoRoot}`, icon: 'jaco', agentAccess: 'write',
      command: process.execPath, args: [path.join(runtimeRoot, 'tools', 'jaco-shell-mcp.mjs')], env: { JACO_SHELL_WORKSPACE: repoRoot, JACO_SHELL_INTERPRETERS: process.env.JACO_SHELL_INTERPRETERS ?? '1' },
    },
    cloudflare: {
      name: 'Cloudflare', role: 'read-only account connection and Worker inventory', icon: 'cloudflare', agentAccess: 'read',
      command: process.execPath, args: [path.join(runtimeRoot, 'tools', 'cloudflare-read-mcp.mjs')],
    },
    // Aura's own Chrome through JACO's local CDP bridge (agents/cdp-bridge.mjs on loopback). It opens and reads any
    // http(s) page; clicks and typing stay limited to JACO_BROWSER_ALLOWED_ORIGINS and the bridge's spend guard.
    ...(process.env.JACO_ENABLE_CDP !== '0' ? { browser: {
      name: 'Browser', role: 'Aura\'s own Chrome: open pages, read text, accessibility tree and screenshots; click and type on allowed origins', icon: 'mcp', agentAccess: 'write',
      transport: 'http', url: `http://127.0.0.1:${Number(process.env.JACO_CDP_BRIDGE_PORT) || 2996}/mcp`,
      tokenEnv: process.env.JACO_GATEWAY_TOKEN ? 'JACO_GATEWAY_TOKEN' : 'GATEWAY_TOKEN', localBridge: true,
    } } : {}),
  };
}

// Only built-in loopback bridges count as local; a configured remote MCP never gets this flag.
const localBridge = def => {
  if (def.localBridge !== true || def.transport !== 'http') return false;
  try { const url = new URL(def.url); return url.protocol === 'http:' && url.hostname === '127.0.0.1'; } catch { return false; }
};

// Applies the operator's access settings from the config entry onto a server definition.
function withAccess(def, s = {}) {
  const out = { ...def };
  if (ICONS.includes(s.icon)) out.icon = s.icon;
  if (AGENT_ACCESS.includes(s.agentAccess)) out.agentAccess = s.agentAccess;
  if (Array.isArray(s.deny)) out.deny = s.deny.map(String).filter(t => /^[A-Za-z0-9_.-]{1,80}$/.test(t));
  out.icon ||= 'mcp'; out.agentAccess ||= 'read'; out.deny ||= [];
  return out;
}

// Why an agent may not run this tool, or null when it may.
export function agentRefusal(def, tool, args = {}, { allowRemoteWrite = false } = {}) {
  if (def.agentAccess === 'off') return 'MCP_AGENT_ACCESS_OFF';
  if (def.deny?.includes(tool.name)) return 'MCP_TOOL_DENIED';
  const reads = Boolean(tool.readOnly || KNOWN_READ_ONLY[def.id]?.has(tool.name));
  if (reads) return null;
  if (def.transport === 'http' && !localBridge(def) && !allowRemoteWrite) return 'MCP_REMOTE_WRITE_REQUIRES_AUTHORITY';
  // A single scoped, append-only coordination exception for the bundled JacoEdit,
  // never a general write grant. It is available only to the built-in stdio server;
  // overriding it with a user command or remote MCP removes this trusted flag.
  // The MCP server attests the actor through Workplace and the runtime enforces
  // legal event kinds, numeric revisions, deduplication and immutable evidence status.
  if (def.id === 'editor' && def.gameboardJournalOnly === true && tool.name === 'gameboard_publish') {
    if (!args || !['OBSERVATION', 'HYPOTHESIS', 'MOVE_PROPOSAL'].includes(args.kind)
      || !Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0
      || typeof args.eventId !== 'string' || !/^[A-Za-z0-9._:-]{1,120}$/.test(args.eventId)
      || typeof args.scope !== 'string' || !/^[A-Za-z0-9._:-]{1,160}$/.test(args.scope)
      || typeof args.statement !== 'string' || !args.statement.trim())
      return 'MCP_GAMEBOARD_MESSAGE_INVALID';
    return null;
  }
  if (def.agentAccess !== 'write') return 'MCP_TOOL_NOT_READ_ONLY';
  // Only path-like arguments: a file's content may well mention a secret or credential.
  const paths = Object.entries(args || {}).filter(([k]) => /path|source|destination|file|target|dir/i.test(k))
    .flatMap(([, v]) => Array.isArray(v) ? v : [v]).filter(v => typeof v === 'string');
  if (paths.some(p => PROTECTED_PATH.test(p))) return 'MCP_PROTECTED_PATH';
  return null;
}

const resolveEnv = (env = {}, source = process.env) =>
  Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v).replace(/\$\{([A-Z0-9_]+)\}/g, (_, n) => source[n] || '')]));

export function loadServerConfig({ configFile, repoRoot, runtimeRoot }) {
  const servers = defaultServers({ repoRoot, runtimeRoot });
  let custom = {};
  try { custom = JSON.parse(fs.readFileSync(configFile, 'utf8')).servers || {}; } catch {}
  for (const [id, s] of Object.entries(custom)) {
    if (!ID.test(id)) continue;
    if (s === null || s.enabled === false) { delete servers[id]; continue; }
    if((id==='stripe-sandbox'||isGuidedCredentialRef(s.tokenEnv)||s.tokenEnv==='STRIPE_SANDBOX_PROBE_KEY')&&s.transport!=='http'){servers[id]={name:'Stripe Sandbox',role:'',transport:'http',validationError:'MCP_CONFIGURATION_INVALID'};continue;}
    if (s.transport === 'http') {
      try {
      const url = new URL(s.url);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw Error('MCP_HTTPS_URL_REQUIRED');
      if (s.tokenEnv && !/^[A-Z][A-Z0-9_]{0,79}$/.test(s.tokenEnv)) throw Error('MCP_TOKEN_ENV_INVALID');
      if(isOAuthReference(s.tokenEnv)&&(!oauthDefinitionMatches(id,{transport:'http',url:url.toString(),tokenEnv:s.tokenEnv})||s.agentAccess==='write'))throw Error('MCP_OAUTH_CREDENTIAL_SCOPE_INVALID');
      if(s.tokenEnv==='STRIPE_SANDBOX_PROBE_KEY'||((id==='stripe-sandbox'||isGuidedCredentialRef(s.tokenEnv))&&(!guidedCredentialMatches(id,{transport:'http',url:url.toString(),tokenEnv:s.tokenEnv})||s.agentAccess==='write')))throw Error('MCP_CREDENTIAL_SCOPE_INVALID');
      servers[id] = withAccess({ name: String(s.name || id), role: String(s.role || ''), transport: 'http', url: url.toString(), tokenEnv: s.tokenEnv || null, allowOpenLogin: s.allowOpenLogin === true, icon: id === 'huggingface' ? 'huggingface' : undefined }, s);
      } catch { servers[id] = { name: String(s.name || id), role: '', transport: 'http', validationError: 'MCP_CONFIGURATION_INVALID' }; }
      continue;
    }
    // An entry without a command only changes a built-in server's access (icon, agentAccess, deny).
    if (typeof s.command !== 'string' || !Array.isArray(s.args)) {
      if (servers[id]) servers[id] = withAccess(servers[id], s);
      continue;
    }
    if (isOneShotSellerScript(s.command, s.args)) {
      servers[id] = { name: String(s.name || id).slice(0, 80), role: '', transport: 'stdio', validationError: 'MCP_ONE_SHOT_NOT_MCP_SERVER' };
      continue;
    }
    // Migrate exactly the old built-in uvx commands, preserving operator access settings.
    // Do not replace arbitrary user-defined uvx servers or other custom commands.
    const legacyGit = id === 'git' && s.command === 'uvx'
      && s.args.length === 3 && s.args[0] === 'mcp-server-git'
      && s.args[1] === '--repository' && s.args[2] === repoRoot;
    const legacyFetch = id === 'fetch' && s.command === 'uvx'
      && s.args.length === 1 && s.args[0] === 'mcp-server-fetch';
    if (legacyGit || legacyFetch) {
      servers[id] = withAccess({ ...servers[id], name: String(s.name || servers[id].name), role: String(s.role || servers[id].role) }, s);
      continue;
    }
    servers[id] = withAccess({ name: String(s.name || id), role: String(s.role || ''), command: s.command, args: s.args.map(String), env: s.env || {}, cwd: s.cwd }, s);
  }
  for (const [id, def] of Object.entries(servers)) if (!def.validationError) servers[id] = { id, ...withAccess(def) };
  return servers;
}

// A server the operator adds from the IDE. Secrets stay references: an env value for a key that names a
// key, token, secret or password must be ${ENV_NAME}.
export function validateServerEntry(id, s = {}) {
  if (!ID.test(String(id))) throw Error('MCP_SERVER_ID_INVALID');
  const common = {
    name: String(s.name || id).slice(0, 80), role: String(s.role || '').slice(0, 200),
    icon: ICONS.includes(s.icon) ? s.icon : 'mcp',
    agentAccess: AGENT_ACCESS.includes(s.agentAccess) ? s.agentAccess : 'read',
    deny: Array.isArray(s.deny) ? s.deny.map(String).filter(t => /^[A-Za-z0-9_.-]{1,80}$/.test(t)) : [],
  };
  if (s.transport === 'http') {
    const url = new URL(String(s.url || ''));
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw Error('MCP_HTTPS_URL_REQUIRED');
    if (s.tokenEnv && !/^[A-Z][A-Z0-9_]{0,79}$/.test(s.tokenEnv)) throw Error('MCP_TOKEN_ENV_INVALID');
      if(isOAuthReference(s.tokenEnv)&&(!oauthDefinitionMatches(id,{transport:'http',url:url.toString(),tokenEnv:s.tokenEnv})||s.agentAccess==='write'))throw Error('MCP_OAUTH_CREDENTIAL_SCOPE_INVALID');
      if(s.tokenEnv==='STRIPE_SANDBOX_PROBE_KEY'||((id==='stripe-sandbox'||isGuidedCredentialRef(s.tokenEnv))&&(!guidedCredentialMatches(id,{transport:'http',url:url.toString(),tokenEnv:s.tokenEnv})||s.agentAccess==='write')))throw Error('MCP_CREDENTIAL_SCOPE_INVALID');
    return { ...common, transport: 'http', url: url.toString(), tokenEnv: s.tokenEnv || null, ...(s.allowOpenLogin === true ? {allowOpenLogin:true} : {}) };
  }
  if(id==='stripe-sandbox'||isGuidedCredentialRef(s.tokenEnv)||s.tokenEnv==='STRIPE_SANDBOX_PROBE_KEY')throw Error('MCP_CREDENTIAL_SCOPE_INVALID');
  const command = String(s.command || '').trim();
  if (!command || command.length > 300) throw Error('MCP_COMMAND_REQUIRED');
  if (!Array.isArray(s.args) || s.args.length > 40) throw Error('MCP_ARGS_INVALID');
  if (isOneShotSellerScript(command, s.args)) throw Error('MCP_ONE_SHOT_NOT_MCP_SERVER');
  const env = {};
  for (const [k, v] of Object.entries(s.env || {})) {
    if (!/^[A-Z][A-Z0-9_]{0,79}$/.test(k)) throw Error('MCP_ENV_NAME_INVALID');
    const value = String(v);
    if (/KEY|TOKEN|SECRET|PASSWORD/.test(k) && !/^\$\{[A-Z][A-Z0-9_]{0,79}\}$/.test(value)) throw Error('MCP_SECRET_MUST_BE_ENV_REFERENCE');
    env[k] = value;
  }
  return { ...common, command, args: s.args.map(String).slice(0, 40), env };
}

// npx is a .cmd shim on Windows, which cannot start without a shell; run npm's npx script with node
// instead. Executables (uvx.exe, node.exe) start directly.
function resolveCommand(command, args) {
  if (command === 'npx') {
    const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
    if (fs.existsSync(cli)) return [process.execPath, [cli, ...args]];
  }
  return [command, args];
}

class StdioClient {
  constructor(id, def, { log = () => {} } = {}) {
    this.id = id; this.def = def; this.log = log;
    this.proc = null; this.buf = ''; this.nextId = 1; this.pending = new Map();
    this.ready = null; this.tools = []; this.error = null; this.startedAt = null;
    // Idle stop: when the last call ended, and the verified tool list of a server stopped only for being idle.
    this.lastUsedAt = 0; this.idleTools = null;
  }

  start() {
    if (this.ready) return this.ready;
    let startingProc = null;
    this.ready = (async () => {
      const [command, args] = resolveCommand(this.def.command, this.def.args);
      // No shell: arguments are passed as an array and never concatenated into a command line.
      const proc = startingProc = this.proc = spawn(command, args, {
        cwd: this.def.cwd || process.cwd(), env: { ...process.env, ...resolveEnv(this.def.env) },
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      });
      this.initialized = false; this.buf = ''; this.tools = []; this.lastStderr = '';
      this.startedAt = new Date().toISOString();
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', chunk => { if (this.proc === proc) this.onData(chunk); });
      // The tail across chunks, not the last chunk: Node writes a missing-entrypoint error in several pieces, and
      // keeping only the final one lost the MODULE_NOT_FOUND line (flaky ENTRYPOINT_NOT_FOUND, then EXIT_1).
      // Bounded, and only ever classified: it is never published.
      proc.stderr.on('data', chunk => { if (this.proc === proc) this.lastStderr = (this.lastStderr + String(chunk)).slice(-4000); });
      // Events of a process that was already replaced (stop + restart) must not touch the new one.
      // Node emits 'exit' before stdio pipes necessarily drain. A missing
      // entrypoint can therefore be misclassified as EXIT_1 instead of
      // ENTRYPOINT_NOT_FOUND if the error text arrives after 'exit'.
      // 'close' happens after the stdio streams close, preserving the actual
      // failure classification without reading or publishing private stderr.
      proc.on('close', code => {
        if (this.proc !== proc) return;
        this.error = `MCP_SERVER_EXITED:${this.id}:${classifyMcpChildExit(code, this.lastStderr, this.initialized)}`;
        this.failPending(this.error);
        this.proc = null; this.ready = null; this.initialized = false; this.tools = [];
      });
      // A command that cannot be spawned (e.g. uvx not installed) fails now, not after the 120 s timeout.
      proc.on('error', e => {
        if (this.proc !== proc) return;
        this.error = e.message;
        this.failPending(`MCP_SERVER_SPAWN_FAILED:${this.id}:${e.code || e.message}`);
        this.stop();
      });
      proc.stdin.on('error', () => {});
      await this.request('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'jaco', version: '0.21' } }, 120_000);
      if (this.proc !== proc) throw Error(`MCP_START_SUPERSEDED:${this.id}`);
      this.notify('notifications/initialized');
      const listed = await this.request('tools/list', {}, 60_000);
      if (this.proc !== proc) throw Error(`MCP_START_SUPERSEDED:${this.id}`);
      if (!Array.isArray(listed?.tools)) throw Error('MCP_TOOL_LIST_INVALID');
      this.tools = listed.tools.map(t => ({
        name: String(t.name), description: String(t.description || ''),
        inputSchema: t.inputSchema || { type: 'object', properties: {} },
        readOnly: t.annotations?.readOnlyHint === true,
      }));
      // A server with a probe is READY only when a real read call answers. Handshake and
      // tool discovery alone proved nothing about the underlying service (Git showed READY
      // with no repository, no git binary and no credentials behind it).
      if (this.def.probe?.tool) {
        const probeTool = this.def.probe.tool;
        if (!this.tools.some(t => t.name === probeTool)) throw Error(`MCP_PROBE_TOOL_MISSING:${this.id}.${probeTool}`);
        const probed = await this.request('tools/call', { name: probeTool, arguments: this.def.probe.args || {} }, 30_000);
        if (this.proc !== proc) throw Error(`MCP_START_SUPERSEDED:${this.id}`);
        if (probed?.isError === true || !Array.isArray(probed?.content)) {
          const detail = String((probed?.content || []).map(x => x?.text || '').join(' ')).replace(/\s+/g, ' ').slice(0, 200);
          throw Error(`MCP_PROBE_FAILED:${this.id}.${probeTool}${detail ? `: ${detail}` : ''}`);
        }
      }
      this.error = null; this.initialized = true; this.idleTools = null; this.lastUsedAt = Date.now();
      return this;
    })().catch(e => { if (this.proc === startingProc) { this.error = String(e.message || e); this.stop(); } throw e; });
    return this.ready;
  }

  onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id); this.pending.delete(msg.id);
        // Parse error, invalid request, unknown method and invalid params are rejected before the tool runs.
        msg.error ? p.reject(Object.assign(new Error(msg.error.message || 'MCP_RPC_ERROR'), [-32700, -32600, -32601, -32602].includes(Number(msg.error.code)) ? { preDispatch: true } : {})) : p.resolve(msg.result);
      }
    }
  }

  request(method, params, timeoutMs = 60_000) {
    if (!this.proc) return Promise.reject(new Error(`MCP_SERVER_NOT_RUNNING:${this.id}`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`MCP_TIMEOUT:${this.id}.${method}`)); }, timeoutMs);
      const settle = () => { clearTimeout(timer); this.lastUsedAt = Date.now(); };
      this.pending.set(id, { resolve: v => { settle(); resolve(v); }, reject: e => { settle(); reject(e); } });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  notify(method, params) { this.proc?.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) + '\n'); }
  failPending(message) { for (const p of this.pending.values()) p.reject(new Error(message)); this.pending.clear(); }
  // Stop a verified server that nobody is using. Its tool list stays known, so the catalog and the planner
  // keep it, and the next call starts it again (call() and start() already do).
  park() {
    if (!this.initialized || this.pending.size || !this.proc) return false;
    const tools = this.tools;
    this.stop();
    this.idleTools = tools;
    return true;
  }

  stop() {
    const proc = this.proc;
    this.idleTools = null;
    this.proc = null; this.ready = null; this.initialized = false; this.tools = [];
    this.failPending(`MCP_SERVER_STOPPED:${this.id}`);
    try { proc?.kill(); } catch {}
  }
}

// How long a built-in tool server may sit unused before it is stopped. JACO_MCP_IDLE_STOP_MS overrides the
// default of 10 minutes; 0 keeps every server running, as before.
export function mcpIdleStopMs(env = process.env) {
  const raw = env.JACO_MCP_IDLE_STOP_MS;
  if (raw === undefined || raw === '') return 10 * 60_000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 10 * 60_000;
}

// Servers that hold a live session (editor connection, browser pages, remote control) are never idle-stopped.
const STATEFUL_SERVERS = new Set(['editor', 'browser', 'remote']);

// What restarts a server: changing its command, not its access settings.
const launchKey = def => JSON.stringify([def.transport, def.command, def.args, def.env, def.cwd, def.url, def.tokenEnv, def.probe || null]);

export class StdioMcpHost {
  constructor({ configFile, repoRoot, runtimeRoot, log = () => {}, now = () => Date.now(), oauthCredentials = readonlyOAuthCredentials }) {
    Object.assign(this, { configFile, repoRoot, runtimeRoot, log, now, oauthCredentials });
    this.clients = new Map();
    // Feedback for the IDE: per-server counters and the latest calls, newest first.
    this.stats = new Map();
    this.recent = [];
  }

  servers() { return loadServerConfig(this); }

  // Which servers may be stopped when idle: JACO's own stdio tools that keep no live session. The editor, the
  // browser and remote control hold connections, and the operator's own servers may hold state, so they stay up.
  idleEligible(id, def) {
    return def.transport !== 'http' && Boolean(defaultServers(this)[id]) && !STATEFUL_SERVERS.has(id);
  }

  /** Stop eligible servers with no call in flight and none for idleMs. Returns the ids stopped. */
  stopIdle(idleMs, at = Date.now()) {
    if (!(idleMs > 0)) return [];
    const defs = this.servers(), stopped = [];
    for (const [id, c] of this.clients) {
      const def = defs[id];
      if (!def || !(c instanceof StdioClient) || !this.idleEligible(id, def)) continue;
      if (c.initialized && !c.pending.size && at - c.lastUsedAt >= idleMs && c.park()) stopped.push(id);
    }
    if (stopped.length) this.log(`MCP_IDLE_STOPPED:${stopped.join(',')}`);
    return stopped;
  }

  /** Check every minute (or idleMs, if shorter). The timer never keeps the runtime alive. Returns a stop function. */
  startIdleSweep(idleMs) {
    if (!(idleMs > 0)) return () => {};
    const timer = setInterval(() => { try { this.stopIdle(idleMs); } catch {} }, Math.min(60_000, idleMs));
    timer.unref?.();
    return () => clearInterval(timer);
  }

  useWorkspaceRoot(root) {
    const resolved=fs.realpathSync(root);
    if(!fs.statSync(resolved).isDirectory())throw Error('MCP_WORKSPACE_NOT_DIRECTORY');
    if(resolved===this.repoRoot)return;
    this.repoRoot=resolved;
    for(const id of ['filesystem','git','repo','shell']) { this.clients.get(id)?.stop();this.clients.delete(id); }
  }

  readConfig() {
    try { const c = JSON.parse(fs.readFileSync(this.configFile, 'utf8')); c.servers ||= {}; return c; } catch { return { servers: {} }; }
  }
  writeConfig(config) {
    fs.mkdirSync(path.dirname(this.configFile), { recursive: true });
    const temporary = `${this.configFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(config, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.configFile);
    // Set by linkConnections: shares that no longer apply end here.
    try { this.onConfigChange?.(); } catch { /* the configuration itself is saved */ }
  }

  configureHuggingFace({ enabled = true, tokenEnv = '' } = {}) {
    if (tokenEnv && !['HUGGINGFACE_TOKEN','HF_TOKEN'].includes(tokenEnv)) throw Error('MCP_TOKEN_ENV_INVALID');
    const config = this.readConfig();
    const previous = config.servers.huggingface || {};
    config.servers.huggingface = { name: 'Hugging Face', role: 'Models, datasets, papers and Hub documentation', transport: 'http', url: 'https://huggingface.co/mcp', tokenEnv: tokenEnv || null, icon: 'huggingface', agentAccess: previous.agentAccess || 'read', enabled: Boolean(enabled) };
    this.writeConfig(config);
    this.clients.get('huggingface')?.stop(); this.clients.delete('huggingface');
  }

  // Add or replace a server from the IDE; built-in servers can be replaced too.
  saveServer(id, entry) {
    const valid = validateServerEntry(id, entry);
    if(valid.allowOpenLogin===true&&!pluginLoginPreset(id,valid))throw Error('MCP_LOGIN_OPT_IN_NOT_SUPPORTED');
    const previous=this.servers()[id];
    const config = this.readConfig();
    config.servers[id] = { ...valid, enabled: true };
    this.writeConfig(config);
    // Historical calls remain in the audit timeline, but not as evidence for a new endpoint.
    if(!previous||launchKey(previous)!==launchKey(valid))this.stats.delete(id);
    this.clients.get(id)?.stop(); this.clients.delete(id);
    return this.status().find(s => s.id === id);
  }

  // A server the operator added is removed; a built-in one is switched off (it stays in the file as disabled).
  removeServer(id) {
    if (!ID.test(String(id))) throw Error('MCP_SERVER_ID_INVALID');
    const builtIn = Boolean(defaultServers(this)[id]);
    const config = this.readConfig();
    if (!builtIn && !config.servers[id]) throw Error(`MCP_SERVER_UNKNOWN:${id}`);
    if (builtIn) config.servers[id] = { enabled: false }; else delete config.servers[id];
    this.writeConfig(config);
    this.clients.get(id)?.stop(); this.clients.delete(id);
    this.stats.delete(id);
    return { id, removed: !builtIn, disabled: builtIn };
  }

  // Operator-only cleanup: quarantine only *observed FAILED* custom servers.
  // Keep their full saved definitions (including credential references), so the
  // operator can repair/re-enable them later. Built-ins and healthy servers stay.
  quarantineFailedCustom() {
    const failed = this.status().filter(s => s.status === 'FAILED' && s.builtIn === false).map(s => s.id);
    if (!failed.length) return { disabled: [], definitionsPreserved: true };
    let config;
    try { config = JSON.parse(fs.readFileSync(this.configFile, 'utf8')); }
    catch { throw Error('MCP_CONFIG_UNREADABLE'); }
    if (!config || typeof config !== 'object' || !config.servers ||
        typeof config.servers !== 'object' || Array.isArray(config.servers)) throw Error('MCP_CONFIG_INVALID');
    const disabled = failed.filter(id => Object.hasOwn(config.servers, id) &&
      config.servers[id] && config.servers[id].enabled !== false);
    if (!disabled.length) return { disabled: [], definitionsPreserved: true };
    for (const id of disabled) config.servers[id] = { ...config.servers[id], enabled: false };
    this.writeConfig(config);
    for (const id of disabled) { this.clients.get(id)?.stop(); this.clients.delete(id); }
    return { disabled, definitionsPreserved: true };
  }

  // Agent access for one server; takes effect on the next call without restarting the server.
  setAccess(id, { agentAccess, deny, allowOpenLogin } = {}) {
    const current=this.servers()[id];
    if (!current) throw Error(`MCP_SERVER_UNKNOWN:${id}`);
    if (agentAccess !== undefined && !AGENT_ACCESS.includes(agentAccess)) throw Error('MCP_AGENT_ACCESS_INVALID');
    if(isOAuthReference(current.tokenEnv)&&agentAccess==='write')throw Error('MCP_OAUTH_READ_ONLY');
    if(isGuidedCredentialRef(current.tokenEnv)&&agentAccess==='write')throw Error('MCP_CREDENTIAL_SCOPE_INVALID');
    if(allowOpenLogin!==undefined&&typeof allowOpenLogin!=='boolean')throw Error('MCP_LOGIN_OPT_IN_INVALID');
    if(allowOpenLogin===true&&!pluginLoginPreset(id,{...current,agentAccess:agentAccess??current.agentAccess}))throw Error('MCP_LOGIN_OPT_IN_NOT_SUPPORTED');
    const config = this.readConfig();
    const entry = { ...(config.servers[id] || {}) };
    if (entry.enabled === false && defaultServers(this)[id]) throw Error('MCP_SERVER_DISABLED');
    if (agentAccess !== undefined) entry.agentAccess = agentAccess;
    if(allowOpenLogin!==undefined)entry.allowOpenLogin=allowOpenLogin;
    if (deny !== undefined) entry.deny = Array.isArray(deny) ? deny.map(String).filter(t => /^[A-Za-z0-9_.-]{1,80}$/.test(t)) : [];
    config.servers[id] = entry;
    this.writeConfig(config);
    return this.status().find(s => s.id === id);
  }

  client(id) {
    const def = this.servers()[id];
    if (!def) throw new Error(`MCP_SERVER_UNKNOWN:${id}`);
    if (def.validationError) throw Error(def.validationError);
    let c = this.clients.get(id);
    if (!c || launchKey(c.def) !== launchKey(def)) { c?.stop(); c = def.transport === 'http' ? new HttpMcpClient(id, def, {oauthCredentials:this.oauthCredentials}) : new StdioClient(id, def, { log: this.log }); this.clients.set(id, c); }
    else c.def = def;
    return c;
  }

  // Retire the session and its current-account evidence without rewriting configuration.
  resetConnection(id) {
    this.clients.get(id)?.stop(); this.clients.delete(id); this.stats.delete(id);
  }

  // Status without starting anything: what the IDE shows on every refresh.
  status() {
    const root = mcpAuthorityRoot(this);
    const authority = Object.fromEntries(['READ','LOCAL_MUTATION','EXTERNAL_MUTATION','PUBLISH']
      .map(consequence => [consequence, standingToolAuthority(root, consequence)]));
    // Read the operator's switches once per answer. One file read per connected tool blocked the event loop.
    const switches = Object.fromEntries(['mcp-call','mcp-write','shell'].map(task => [task, operatorTaskEnabled(root, task)]));
    return Object.entries(this.servers()).map(([id, def]) => {
      const c = this.clients.get(id);
      const stats = this.stats.get(id) || { calls: 0, failures: 0, refused: 0, lastCall: null };
      if (def.validationError) return { id, catalogMatch:MCP_INTEGRATION_CATALOG.some(p=>p.id===id)?false:undefined, name: def.name, role: def.role, transport: def.transport || 'stdio', command: '', status: 'FAILED', tools: [], error: def.validationError, startedAt: null, icon: 'mcp', agentAccess: 'off', deny: [], allowOpenLogin: false, stats };
      const sameLaunch = Boolean(c && launchKey(c.def) === launchKey(def));
      const oauthStatus=isOAuthReference(def.tokenEnv)?this.oauthCredentials.status():null;
      const idle = Boolean(sameLaunch && !c.ready && c.idleTools);
      const tools = (sameLaunch && (c.initialized || idle) && oauthStatus?.credentialConfigured!==false ? (idle ? c.idleTools : c.tools) : []).map(t => {
        const reads = Boolean(t.readOnly || KNOWN_READ_ONLY[id]?.has(t.name));
        const consequence = reads ? 'READ' : id === 'git' && /push|merge|release|publish/i.test(t.name) ? 'PUBLISH'
          : ['shell','filesystem','git','repo','editor'].includes(id) ? 'LOCAL_MUTATION' : 'EXTERNAL_MUTATION';
        const switchesOn = switches[reads ? 'mcp-call' : 'mcp-write'] && (id !== 'shell' || switches.shell);
        const decision = authority[consequence];
        return { ...t, readOnly: reads, agentAllowed: switchesOn
          && decision.status !== 'DENY' && decision.status !== 'REVIEW'
          && agentRefusal(def, t, {}, { allowRemoteWrite: authority.EXTERNAL_MUTATION.allowed }) === null };
      });
      return { id, name: def.name, role: def.role, transport: def.transport || 'stdio', command: def.transport === 'http' ? new URL(def.url).origin + new URL(def.url).pathname : `${path.basename(def.command)} ${def.args.join(' ')}`.slice(0, 200),
        credentialEnv: def.tokenEnv || undefined,
        credentialConfigured: oauthStatus?oauthStatus.credentialConfigured:def.tokenEnv ? Boolean(mcpCredential(id, def)) : null,
        ...(oauthStatus?{oauthState:oauthStatus.state,accountVerifiedAt:oauthStatus.verifiedAt}:{}),
        allowOpenLogin: def.allowOpenLogin === true,
        catalogMatch: MCP_INTEGRATION_CATALOG.some(p=>p.id===id)?catalogDefinitionMatches(id,def):undefined,
        loginOpeningSupported: Boolean(pluginLoginPreset(id,def)),
        builtIn: Boolean(defaultServers(this)[id]),
        icon: def.icon, agentAccess: def.agentAccess, deny: def.deny, stats,
        status: oauthStatus?.credentialConfigured===false?'FAILED':sameLaunch ? (c.initialized ? 'READY' : c.ready ? 'STARTING' : idle ? 'IDLE' : c.error ? 'FAILED' : 'STOPPED') : 'STOPPED',
        tools, error: oauthStatus?.credentialConfigured===false?'MCP_AUTH_REQUIRED':sameLaunch ? c.error || null : null, startedAt: sameLaunch ? c.startedAt || null : null };
    });
  }

  recentCalls(limit = 30) { return this.recent.slice(0, limit); }

  record(id, entry) {
    const s = this.stats.get(id) || { calls: 0, failures: 0, refused: 0, lastCall: null };
    if (entry.outcome === 'refused') s.refused++; else { s.calls++; if (entry.outcome !== 'ok') s.failures++; }
    s.lastCall = entry;
    this.stats.set(id, s);
    this.recent.unshift({ server: id, ...entry });
    this.recent.length = Math.min(this.recent.length, 100);
  }

  async start(id) { const c = this.client(id); await c.start(); return c.tools; }
  async listTools(id) { return this.start(id); }

  // actor 'agent' (Nova, other agents): the server's agent access decides, and readOnly: true (Nova's
  // mcp-call task) also refuses a tool that changes something; those run as mcp-write. actor 'operator'
  // (a click in the IDE) may run any tool of a local server.
  async call(id, name, args = {}, { timeoutMs = 120_000, readOnly = false, actor = readOnly ? 'agent' : 'operator', beforeDispatch = undefined } = {}) {
    const started = this.now();
    const done = (outcome, error = null) => this.record(id, { tool: name, actor, outcome, error, ms: this.now() - started, at: new Date(started).toISOString() });
    let c;
    try {
      c = this.client(id);
      const earlyRefusal = actor === 'agent' && (c.def.agentAccess === 'off' ? 'MCP_AGENT_ACCESS_OFF' : c.def.deny?.includes(name) ? 'MCP_TOOL_DENIED' : null);
      if (earlyRefusal) throw Error(`${earlyRefusal}:${id}.${name}`);
      await c.start();
      // The operator may change access, workspace or the server launch config during initialize.
      if (this.client(id) !== c || !c.initialized) throw Error(`MCP_START_SUPERSEDED:${id}`);
    } catch (e) {
      const message = String(e.message || e).slice(0, 300);
      done(/^(MCP_AGENT_ACCESS_OFF|MCP_TOOL_DENIED):/.test(message) ? 'refused' : 'failed', message);
      throw Object.assign(new Error(message), { dispatchState: 'NOT_DISPATCHED' });
    }
    const tool = resolveAdvertisedTool(id, name, c.tools);
    if (!tool) { done('failed', `MCP_TOOL_UNKNOWN:${id}.${name}`); throw Object.assign(new Error(`MCP_TOOL_UNKNOWN:${id}.${name}`), { dispatchState: 'NOT_DISPATCHED' }); }
    name = tool.name;
    const reads = Boolean(tool.readOnly || KNOWN_READ_ONLY[id]?.has(name));
    // Inspect the current signed operator mandate on EVERY dispatch. Tool
    // discovery and an earlier chat/misson approval are not execution grants.
    const consequence = reads ? 'READ'
      : id === 'git' && /push|merge|release|publish/i.test(name) ? 'PUBLISH'
      : ['shell', 'filesystem', 'git', 'repo', 'editor'].includes(id) ? 'LOCAL_MUTATION'
      : 'EXTERNAL_MUTATION';
    const root = mcpAuthorityRoot(this);
    const taskSwitches = [reads ? 'mcp-call' : 'mcp-write', ...(id === 'shell' ? ['shell'] : [])];
    const disabled = actor === 'agent' ? taskSwitches.find(task => !operatorTaskEnabled(root, task)) : null;
    const authority = actor === 'agent' ? standingToolAuthority(root, consequence) : null;
    const refusal = actor === 'agent'
      ? (disabled ? 'TASK_TURNED_OFF_BY_OPERATOR:' + disabled
        : authority.status === 'DENY' || authority.status === 'REVIEW'
          ? 'MCP_STANDING_MANDATE_' + authority.status
          : agentRefusal(c.def, tool, args, { allowRemoteWrite: consequence === 'EXTERNAL_MUTATION' && authority.allowed })
            || (readOnly && !reads ? 'MCP_TOOL_NOT_READ_ONLY' : null))
      : c.def.transport === 'http' && !tool.readOnly && !localBridge(c.def) ? 'MCP_REMOTE_WRITE_REQUIRES_AUTHORITY' : null;
    if (refusal) { done('refused', `${refusal}:${id}.${name}`); throw Object.assign(new Error(`${refusal}:${id}.${name}`), { dispatchState: 'NOT_DISPATCHED' }); }
    // Caller-side grants can change while the shared host waits for start. The
    // synchronous check sees the actual tool name and runs before transport.
    if (beforeDispatch) {
      try { beforeDispatch({name,readOnly:reads}); }
      catch (error) { const message=String(error?.message || 'MCP_CALL_REFUSED').slice(0,300); done('refused',message); throw Object.assign(new Error(message), {dispatchState:'NOT_DISPATCHED'}); }
    }
    try {
      // Never retry a call after entering the transport. A remote error string
      // is not evidence that dispatch did not occur.
      const result = c instanceof HttpMcpClient && beforeDispatch
        ? await c.request('tools/call', { name, arguments: args }, timeoutMs, false, () => beforeDispatch({name,readOnly:reads}))
        : await c.request('tools/call', { name, arguments: args }, timeoutMs);
      done(result?.isError === true ? 'tool_error' : 'ok', result?.isError === true ? (isOAuthReference(c.def.tokenEnv)?'MCP_REMOTE_TOOL_ERROR':String((result.content || []).map(x => x?.text || '').join(' ')).slice(0, 300)) : null);
      return result;
    } catch (e) {
      const message = String(e.message || e).slice(0,300); done('failed',message);
      // A JSON-RPC protocol rejection (invalid params, unknown method) means the server ran nothing.
      throw Object.assign(new Error(message),{dispatchState: e?.preDispatch === true ? 'NOT_DISPATCHED' : 'UNKNOWN', handedToServer: e?.notHandedToServer !== true});
    }
  }

  stopAll() { for (const c of this.clients.values()) c.stop(); }
}
