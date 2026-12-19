import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'dotenv';
import { ensureGatewayToken } from '../../scripts/setup.mjs';
import { auraToolIdentity } from '../../gateway/src/workplace/aura-tool-identity.mjs';
import { readStartupEvidence } from './startup-evidence.mjs';
import { WORKER_WITHHELD_KEY } from './planner-choice.mjs';
import { executable, chromeExecutable, chromeLaunchArgs } from './chrome-bootstrap.mjs';
export { executable, chromeExecutable, chromeLaunchArgs };

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Pin browser startup to one concrete Chrome page. A URL alone can match multiple
// JACO tabs; Browser Hands-Off intentionally refuses ambiguous targets.
export function browserAttachPayload(target, port) {
  const targetId = String(target?.id || '');
  const urlIncludes = String(target?.url || '');
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(targetId) || !target?.webSocketDebuggerUrl || !urlIncludes) {
    throw new Error('CHROME_TARGET_ID_INVALID');
  }
  return { port, urlIncludes, targetId };
}
// A runtime is a directory whose server.ts serves the identity readiness probes. The repository root
// also has a legacy server.ts without it; picking that one left startup waiting on a route that never exists.
const isRuntime = dir => fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'server.ts'))
  && fs.readFileSync(path.join(dir, 'server.ts'), 'utf8').includes('/api/runtime/identity');
export function runtimeDirectory(root, configured) {
  if (configured) return path.resolve(root, configured);
  if (isRuntime(root)) return root;
  const candidates = fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory())
    .map(e => path.join(root, e.name)).filter(isRuntime);
  if (candidates.length !== 1) throw new Error(candidates.length ? 'RUNTIME_DIR_AMBIGUOUS:set JACO_RUNTIME_DIR' : 'RUNTIME_DIR_MISSING:set JACO_RUNTIME_DIR');
  return candidates[0];
}
// Service port -> environment variable. One table for configuration, resolution and persistence.
export const PORT_ENV = { runtime: 'PORT', workplace: 'JACO_WORKPLACE_PORT', seer: 'SEER_PORT', remote: 'JACO_REMOTE_BRIDGE_PORT', a2a: 'JACO_A2A_PORT', novaBridge: 'NOVA_BRIDGE_PORT', cdp: 'JACO_CDP_BRIDGE_PORT', gateway: 'JACO_GATEWAY_PORT', chrome: 'CDP_PORT' };
export const resolvedPortsFile = dataRoot => path.join(dataRoot, '.jaco', 'state', 'resolved-ports.json');
// Ports chosen automatically after a foreign process took a default. Entries only apply while the
// operator's requested port is unchanged, so editing PORT in .env always wins over an old resolution.
export function readResolvedPorts(dataRoot) {
  try {
    const data = JSON.parse(fs.readFileSync(resolvedPortsFile(dataRoot), 'utf8'));
    return data && data.schema === 'jaco.resolved-ports/v1' && data.ports && typeof data.ports === 'object' ? data.ports : {};
  } catch { return {}; }
}
function applyResolvedPorts(ports, resolved) {
  for (const [key, entry] of Object.entries(resolved)) {
    if (key in PORT_ENV && entry && entry.requested === ports[key] && Number.isInteger(entry.port) && entry.port >= 1 && entry.port <= 65535) ports[key] = entry.port;
  }
}
// Every URL and variable derived from a port lives here so a later port change cannot leave a stale consumer.
export function portEnvironment(env, ports, previous = null) {
  for (const [key, name] of Object.entries(PORT_ENV)) env[name] = String(ports[key]);
  const local = key => `http://127.0.0.1:${ports[key]}`;
  env.JACO_RUNTIME_URL = local('runtime');
  env.JACO_BASE_URL = env.JACO_RUNTIME_URL;
  env.JACO_WORKPLACE_URL = local('workplace');
  env.SEER_URL = local('seer');
  env.JACO_REMOTE_BRIDGE_URL = local('remote');
  env.JACO_NOVA_URL = local('novaBridge');
  env.NOVA_BRIDGE_URL = env.JACO_NOVA_URL;
  if (!env.JACO_A2A_PUBLIC_URL || (previous && env.JACO_A2A_PUBLIC_URL === `http://127.0.0.1:${previous.a2a}`)) env.JACO_A2A_PUBLIC_URL = local('a2a');
}
export function configuration(root = ROOT, inherited = process.env, overrides = {}) {
  root = path.resolve(root);
  // Installed Program Files are immutable; per-user credentials, mission state and startup receipts live elsewhere.
  const dataRoot = inherited.JACO_DATA_DIR ? path.resolve(inherited.JACO_DATA_DIR) : root;
  const file = path.join(dataRoot, '.env');
  const env = { ...(fs.existsSync(file) ? parse(fs.readFileSync(file)) : {}), ...inherited, ...overrides };
  env.JACO_DATA_DIR = dataRoot;
  if (env.JACO_INSTALLED === '1') {
    // All supervised children must resolve writable state outside the immutable
    // payload. Keep explicit absolute, external locations and source defaults.
    const outsidePackage = (key, fallback) => {
      const dir = String(env[key] || fallback).trim();
      const resolved = path.resolve(dir);
      const relative = path.relative(root, resolved);
      if (!path.isAbsolute(dir) || !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
        throw new Error(`INSTALLED_STATE_PATH_OUTSIDE_PACKAGE_REQUIRED:${key}`);
      }
      return resolved;
    };
    env.JACO_DATA_DIR = outsidePackage('JACO_DATA_DIR', dataRoot);
    const customSeer = Boolean(env.SEER_STATE_DIR);
    env.SEER_STATE_DIR = outsidePackage('SEER_STATE_DIR', path.join(dataRoot, '.agent-state', 'seer'));
    env.JACO_MEMORY_DIR = outsidePackage('JACO_MEMORY_DIR', customSeer
      ? path.join(env.SEER_STATE_DIR, 'memory')
      : path.join(dataRoot, '.jaco', 'memory', 'seer'));
    env.NOVA_STATE_DIR = outsidePackage('NOVA_STATE_DIR', path.join(dataRoot, '.agent-state', 'nova'));
    env.JACO_CDP_ACTION_DIR = outsidePackage('JACO_CDP_ACTION_DIR', path.join(env.NOVA_STATE_DIR, 'cdp-actions'));
  }
  delete env.NODE_TLS_REJECT_UNAUTHORIZED;
  const runtime = runtimeDirectory(root, env.JACO_RUNTIME_DIR);
  const manifest = JSON.parse(fs.readFileSync(path.join(runtime, 'package.json'), 'utf8'));
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) throw new Error('RUNTIME_VERSION_MISSING');
  const releasePath = path.join(runtime, 'CURRENT_RELEASE.json');
  let releaseId = null;
  if (fs.existsSync(releasePath)) {
    const release = JSON.parse(fs.readFileSync(releasePath, 'utf8'));
    if (release.version !== manifest.version) throw new Error('RUNTIME_RELEASE_VERSION_MISMATCH');
    if (typeof release.releaseId !== 'string' || !release.releaseId.trim()) throw new Error('RUNTIME_RELEASE_ID_MISSING');
    releaseId = release.releaseId;
  }
  const port = (key, fallback) => {
    const n = Number(env[key] || fallback);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`INVALID_PORT:${key}`);
    return n;
  };
  const ports = { runtime: port('PORT', 3000), workplace: port('JACO_WORKPLACE_PORT', 2995), seer: port('SEER_PORT', 2997), remote: port('JACO_REMOTE_BRIDGE_PORT', 2994), a2a: port('JACO_A2A_PORT', 2998), novaBridge: port('NOVA_BRIDGE_PORT', 4243), cdp: port('JACO_CDP_BRIDGE_PORT', 2996), gateway: port('JACO_GATEWAY_PORT', 4250) };
  ports.chrome = port('CDP_PORT', 9222);
  const requestedPorts = { ...ports };
  applyResolvedPorts(ports, readResolvedPorts(dataRoot));
  // Operator 2026-10-22: the agent connects its own browser. Chrome (a dedicated JACO profile), the Nova bridge
  // and the CDP MCP start by default; JACO_ENABLE_CDP=0 turns them off. The ChatGPT gateway stays opt-in
  // (JACO_ENABLE_CHATGPT_GATEWAY=1, or the earlier JACO_ENABLE_CDP=1 that used to start it).
  const cdp = env.JACO_ENABLE_CDP !== '0';
  const gateway = env.JACO_ENABLE_CHATGPT_GATEWAY === '1' || env.JACO_ENABLE_CDP === '1';
  const enabledPorts = Object.entries(ports).filter(([key]) => key === 'gateway' ? gateway : ['chrome','cdp','novaBridge'].includes(key) ? cdp : true).map(([, value]) => value);
  if (new Set(enabledPorts).size !== enabledPorts.length) throw new Error('DUPLICATE_LISTENER_PORT');
  Object.assign(env, { HOST: '127.0.0.1', JACO_WORKPLACE_HOST: '127.0.0.1', JACO_A2A_HOST: '127.0.0.1', GATEWAY_TOKEN: env.JACO_GATEWAY_TOKEN || env.GATEWAY_TOKEN || '', SEER_TOKEN: env.JACO_GATEWAY_TOKEN || env.GATEWAY_TOKEN || '', DISABLE_HMR: 'true', JACO_WORKPLACE_SUPERVISE_NOVA: '1', JACO_WORKPLACE_SUPERVISE_SEER: '0', JACO_SEER_HOST: 'runtime', JACO_WORKPLACE_REQUIRED: '1', JACO_MCP_REPO_ROOT: root, JACO_INSTALL_ROOT: root, JACO_RUNTIME_DIR: runtime });
  // Single Aura runtime: SEER (strategy) and Nova (execution) are internal capabilities.
  // Do not spin up or pin Ollama simply because it happens to be installed.
  // Reject the retired independent-model profile, rather than silently changing its security policy.
  if (env.JACO_AURA_UNIFIED_RUNTIME === '0') throw new Error('AURA_LEGACY_MODEL_PROFILE_UNSUPPORTED');
  env.JACO_AURA_UNIFIED_RUNTIME = '1';
  env.JACO_SEER_PROVIDER_PREFERENCE = 'aura';
  env.JACO_WORKPLACE_SUPERVISE_MODEL = '0';
  env.JACO_MODEL_PROVIDER = 'aura';
  env.JACO_VSCODE_EMBED ??= '1';
  env.JACO_AUTO_APPROVE_LEVEL ??= '5';
  env.JACO_AUTO_START_TOOLS ??= '1';
  env.JACO_RELEASE_ROOT = runtime;
  portEnvironment(env, ports);
  // One model choice for every service. Without this each service reads the file under its own working
  // directory, and the planner can stay pinned to a model the operator replaced long ago.
  env.JACO_PLANNER_CHOICE_FILE ||= path.join(dataRoot === root ? runtime : dataRoot, '.jaco', 'state', 'provider-preference.json');
  env.JACO_A2A_BEARER ||= env.A2A_BEARER_TOKEN || '';
  const mode = env.JACO_START_MODE || 'auto';
  if (!['auto','source','source-static','production'].includes(mode)) throw new Error('START_MODE_INVALID');
  const built = fs.existsSync(path.join(runtime, 'dist/server.cjs')) && fs.existsSync(path.join(runtime, 'dist/index.html'));
  if (mode === 'production' && !built) throw new Error('PRODUCTION_BUILD_REQUIRED');
  if (mode === 'source-static' && !fs.existsSync(path.join(runtime, 'dist/index.html'))) throw new Error('CLIENT_BUILD_REQUIRED:npm --prefix runtime run build:client');
  const production = mode === 'production' || (mode === 'auto' && built);
  const staticUi = production || mode === 'source-static';
  return { root, dataRoot, runtime, version: manifest.version, releaseId, env, ports, requestedPorts, production, staticUi, cdp, gateway, tunnel: env.JACO_START_TUNNEL === '1' };
}
export function serviceEnvironment(config, kind) {
  const env = { ...config.env };
  // Secrets never appear in arguments or status. Publication/payment credentials
  // are withheld from all background workers, including the Workplace children.
  for (const k of Object.keys(env)) {
    if (/^(STRIPE_|GITHUB_TOKEN$|GH_TOKEN$|CLOUDFLARE_|SKYFIRE_|CDP_API_KEY)/.test(k)) env[k] = '';
    if (kind !== 'workplace' && /^(JACO_CHATGPT_WORKPLACE_TOKEN|JACO_WORKPLACE_OPERATOR_TOKEN)$/.test(k)) env[k] = '';
    if (kind !== 'runtime' && WORKER_WITHHELD_KEY.test(k)) env[k] = '';
  }
  if (kind === 'runtime') {
    // Preserve legacy checkout behavior unless this is a packaged product with a separate writable data root.
    if (config.dataRoot === config.root) delete env.JACO_WORKSPACE_ROOT;
    else env.JACO_WORKSPACE_ROOT = config.dataRoot;
    env.NODE_ENV = (config.staticUi ?? config.production) ? 'production' : 'development';
    env.OLLAMA_BASE_URL = (env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/v1\/?$/, '').replace(/\/$/, '') + '/v1';
  } else env.JACO_WORKSPACE_ROOT = config.dataRoot || config.root;
  return env;
}
export function definitions(c) {
  const node = process.execPath;
  const svc = (id, cwd, args, endpoint, accept) => ({ id, cwd, cmd: node, args, url: endpoint, accept });
  const url = (id, p = '/health') => `http://127.0.0.1:${c.ports[id]}${p}`;
  const items = [
    svc('workplace', c.root, ['--experimental-sqlite', 'gateway/src/workplace/workplace-server.mjs'], url('workplace'), d => d.schema === 'jaco.workplace/v1' && d.status === 'READY'),
    svc('runtime', c.runtime, c.production ? ['dist/server.cjs'] : ['--import', 'tsx', 'server.ts'], url('runtime', '/api/runtime/identity'), d => d.success === true && d.product === 'JACO Autonomus IDE' && d.version === c.version && (!c.releaseId || d.releaseId === c.releaseId)),
    svc('seer', c.root, [], url('seer'), d => d.ok === true && d.service === 'seer'),
    svc('remote', c.root, ['agents/remote-bridge.mjs'], url('remote'), d => d.ok === true && d.service === 'jaco-remote-bridge'),
    svc('a2a', c.runtime, ['gateway/src/a2a-server.mjs'], url('a2a'), d => d.success === true && d.product === 'JACO Continuum A2A Adapter'),
  ];
  if (c.cdp) items.push(
    svc('novaBridge', c.root, ['agents/nova-bridge.mjs'], url('novaBridge'), d => d.ok === true && d.service === 'nova-bridge'),
    svc('cdp', c.root, ['agents/cdp-bridge.mjs'], url('cdp'), d => d.ok === true && d.service === 'jaco-cdp-mcp'),
  );
  if (c.gateway) items.push(svc('gateway', c.root, ['gateway/src/chatgpt-nova-gateway.mjs'], url('gateway'), d => d.ok === true && d.service === 'jaco-chatgpt-nova-gateway'));
  for (const item of items) if (item.id === 'workplace') item.token = c.env.JACO_WORKPLACE_TOKEN || '';
  return items;
}
export function ollamaExecutable(env, platform = process.platform) {
  return executable(env, env.JACO_OLLAMA_EXECUTABLE, platform === 'win32' ? 'ollama.exe' : 'ollama',
    platform === 'win32' && env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'Programs/Ollama/ollama.exe')] : []);
}
export function tunnelCommandMatches(command, config) {
  const match = String(command || '').match(/--config(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/i);
  const value = match?.[1] || match?.[2] || match?.[3];
  return Boolean(value && path.resolve(value).toLowerCase() === path.resolve(config).toLowerCase() && /\btunnel\b.*\brun\b/i.test(command));
}
async function probe(s, token) {
  try {
    token = s.token ?? token;
    const r = await fetch(s.url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(5000) });
    const data = await r.json();
    return { id: s.id, url: s.url, state: r.ok && s.accept(data) ? 'READY' : 'UNHEALTHY', http: r.status, data };
  } catch { return { id: s.id, url: s.url, state: 'UNREACHABLE' }; }
}
async function occupied(url) {
  const u = new URL(url);
  return new Promise(resolve => {
    const socket = net.connect(Number(u.port), u.hostname);
    socket.setTimeout(1000);
    const done = value => { socket.destroy(); resolve(value); };
    socket.once('connect', () => done(true)); socket.once('error', () => done(false)); socket.once('timeout', () => done(false));
  });
}
export function optionalStartupService(id) {
  // SEER is the planner, not the product surface: a dead or blocked planner must
  // degrade startup with its exact error visible, never stop Desktop or Link.
  // Destructive execution stays fail-closed behind mandate/approval elsewhere.
  return ['seer', 'nova', 'nova-supervisor', 'nova-session', 'remote', 'a2a', 'novaBridge', 'cdp', 'gateway', 'tunnel'].includes(id);
}
export function classifyStartupServices(observed) {
  const failed = observed.filter(s => s.state !== 'READY');
  return !observed.some(s => s.id === 'runtime' && s.state === 'READY') || failed.some(s => !optionalStartupService(s.id)) ? 'BLOCKED' : failed.length ? 'DEGRADED' : 'READY';
}
export async function waitReady(s, token, timeout = 180000, { child = null, probeImpl = probe, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const deadline = Date.now() + timeout;
  do {
    const checkExit = () => {
      if (child && (child.exitCode != null || child.signalCode != null)) throw new Error(`SERVICE_EXITED_BEFORE_READY:${s.id}:code=${child.exitCode}:signal=${child.signalCode || 'none'}`);
    };
    checkExit();
    const result = await probeImpl(s, token);
    checkExit();
    if (result.state === 'READY') return result;
    await sleep(1500);
  } while (Date.now() < deadline);
  const logService = s.id === 'seer' ? 'runtime' : s.id; // SEER runs in the runtime process and writes to its log.
  throw new Error(`SERVICE_NOT_READY:${s.id}:see logs/startup/${logService}.err.log`);
}
function launch(c, s) {
  const logs = path.join(c.dataRoot || c.root, 'logs', 'startup'); fs.mkdirSync(logs, { recursive: true });
  const out = fs.openSync(path.join(logs, `${s.id}.out.log`), 'a');
  const err = fs.openSync(path.join(logs, `${s.id}.err.log`), 'a');
  const child = spawn(s.cmd, s.args, { cwd: s.cwd, env: serviceEnvironment(c, s.id), windowsHide: true, detached: true, stdio: ['ignore', out, err] });
  fs.closeSync(out); fs.closeSync(err);
  return new Promise((resolve, reject) => { child.once('error', reject); child.once('spawn', () => {
    child.unref();
    try {
      // Retain ownership even if readiness times out. A second click must wait
      // for this process rather than spawning a second executor.
      const record = { pid: child.pid, createdAt: new Date().toISOString(), birth: processBirth(child.pid) };
      fs.writeFileSync(path.join(logs, `${s.id}.process.json`), JSON.stringify(record));
      resolve(child);
    } catch (error) { reject(error); }
  }); });
}
export function processBirth(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  if (process.platform === 'linux') {
    // /proc stat field 22 is the process start time in boot-relative ticks.
    // The comm field may contain spaces or parentheses; split after its last ')'.
    try {
      const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
      const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      return /^[0-9]+$/.test(fields[19] || '') && /^[0-9a-f-]{36}$/i.test(boot) ? 'linux:' + boot + ':' + fields[19] : null;
    } catch { return null; }
  }
  if (process.platform !== 'win32') return null;
  const value = execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command', `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}"; if($p){$p.CreationDate.ToUniversalTime().ToString('o')}`], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim();
  return value || null;
}
export function pendingProcess(c, id) {
  const file = path.join(c.dataRoot || c.root, 'logs/startup', `${id}.process.json`);
  if (!fs.existsSync(file)) return null;
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Number.isInteger(record.pid) || record.pid < 1) throw new Error(`PROCESS_RECORD_INVALID:${id}`);
  try { process.kill(record.pid, 0); } catch (e) { if (e.code === 'ESRCH') return null; throw e; }
  if (!record.birth) throw new Error(`PROCESS_OWNER_NOT_VERIFIED:${id}`);
  // Windows reuses PIDs. A different creation time proves the recorded process has ended, so the record is stale.
  // A foreign process holding the service port is still refused by the listener check.
  const birth = processBirth(record.pid);
  if (!birth) throw new Error(`PROCESS_OWNER_NOT_VERIFIED:${id}`);
  if (birth !== record.birth) { fs.rmSync(file, { force: true }); return null; }
  return record.pid;
}
export function recoverableListener(ownedPid,listenerPid) {
  return Number.isInteger(ownedPid)&&ownedPid>0&&ownedPid===listenerPid;
}
// Evidence only: does not change listener ownership or authorize termination.
export function preflightListenerEvidence(service, reason, listenerIds = []) {
  const url = new URL(service.url);
  const pids = [...new Set(listenerIds.filter(pid => Number.isSafeInteger(pid) && pid > 0))].sort((a, b) => a - b);
  return { service: service.id, port: Number(url.port), reason, pids };
}
function inspectPreflightListener(service, reason) {
  const evidence = preflightListenerEvidence(service, reason);
  if (process.platform !== 'win32') return evidence;
  try {
    const ids = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-NetTCPConnection -LocalPort ${evidence.port} -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -eq '127.0.0.1' -or $_.LocalAddress -eq '0.0.0.0' -or $_.LocalAddress -eq '::' } | Select-Object -ExpandProperty OwningProcess`],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 }).trim().split(/\s+/).map(Number);
    return preflightListenerEvidence(service, reason, ids);
  } catch { return evidence; }
}
// SEER is a direct Workplace child, so it has no independent startup receipt.
// Only the canonical launch command and a birth-verified live parent can prove ownership.
export function verifiedWorkplaceSeer({ workplacePid, workplaceBirth, node, parent, child }) {
  const identity = value => String(value || '').replaceAll('/', '\\').toLowerCase();
  const exactCommand = (processInfo, entry) => {
    if (!node || identity(processInfo.exe) !== identity(node)) return false;
    const match = /^\s*(?:"([^"]+)"|(\S+))\s+--experimental-sqlite\s+(?:"([^"]+)"|(\S+))\s*$/i.exec(processInfo.command || '');
    return Boolean(match && identity(match[1] || match[2]) === identity(node)
      && identity(match[3] || match[4]) === identity(entry));
  };
  return Number.isInteger(workplacePid) && workplacePid > 0
    && Boolean(workplaceBirth && parent && child && parent.birth === workplaceBirth)
    && parent.pid === workplacePid && child.ppid === workplacePid
    && Number.isInteger(child.pid) && child.pid > 0 && child.pid !== workplacePid
    && Date.parse(child.birth) > Date.parse(parent.birth)
    && exactCommand(parent, 'gateway/src/workplace/workplace-server.mjs')
    && exactCommand(child, 'gateway/src/seer-start.mjs');
}
function ownsWorkplaceSeer(c, port) {
  const workplacePid = pendingProcess(c, 'workplace');
  if (!workplacePid || !Number.isInteger(port) || !Number.isInteger(c.ports.workplace)) return false;
  const workplaceBirth = processBirth(workplacePid);
  if (!workplaceBirth || pendingProcess(c, 'workplace') !== workplacePid) return false;
  const ps = "function Get-Listener($port) { @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -eq '127.0.0.1' } | Select-Object -ExpandProperty OwningProcess -Unique) }; " +
    "function Get-Snapshot($id) { $p=Get-CimInstance Win32_Process -Filter ('ProcessId=' + $id); if ($p) { @{pid=[int]$p.ProcessId;ppid=[int]$p.ParentProcessId;exe=$p.ExecutablePath;command=$p.CommandLine;birth=$p.CreationDate.ToUniversalTime().ToString('o')} } }; " +
    " $wp=@(Get-Listener " + c.ports.workplace + "); $se=@(Get-Listener " + port + "); if ($wp.Count -eq 1 -and $wp[0] -eq " + workplacePid + " -and $se.Count -eq 1) { @{parent=(Get-Snapshot $wp[0]);child=(Get-Snapshot $se[0])} | ConvertTo-Json -Compress }";
  try {
    const seen = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 }).trim());
    return verifiedWorkplaceSeer({ ...seen, workplacePid, workplaceBirth, node: process.execPath })
      && pendingProcess(c, 'workplace') === workplacePid && processBirth(workplacePid) === workplaceBirth;
  } catch { return false; }
}
function ownsListener(c,s) {
  if (s.id === 'seer' && process.platform === 'win32' && c.dataRoot !== c.root) return ownsWorkplaceSeer(c, Number(new URL(s.url).port));
  const pid=pendingProcess(c,s.id);
  if(!pid||process.platform!=='win32')return false;
  const port=Number(new URL(s.url).port);
  const listener=Number(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`(Get-NetTCPConnection -LocalPort ${port} -ErrorAction SilentlyContinue | Where-Object { $_.RemotePort -eq 0 } | Select-Object -First 1).OwningProcess`],{encoding:'utf8',windowsHide:true,timeout:15000}).trim());
  return recoverableListener(pid,listener);
}
// Only the canonical installed Core can be recycled for sustained unresponsiveness.
// Verify its recorded PID, birth time and listener again immediately before termination.
// The durable mission leases decide recovery on boot; never replay unknown writes here.
export async function restartOwnedUnhealthyRuntime(c, { unhealthyForMs = 0 } = {}) {
  if (process.platform !== 'win32' || c.dataRoot === c.root || unhealthyForMs < 300_000) return { restarted: false, reason: 'NOT_ELIGIBLE' };
  const service = definitions(c).find(s => s.id === 'runtime');
  const observation = await probe(service, c.env.GATEWAY_TOKEN);
  if (observation.state === 'READY') return { restarted: false, reason: 'RECOVERED' };
  const pid = pendingProcess(c, 'runtime');
  if (!pid) return { restarted: false, reason: 'NO_OWNED_PROCESS' };
  // A foreign listener may not be stopped, even if a stale receipt exists.
  if (await occupied(service.url) && !ownsListener(c, service)) return { restarted: false, reason: 'FOREIGN_LISTENER' };
  const receiptPath = path.join(c.dataRoot, 'logs/startup/runtime.process.json');
  const record = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  if (record.pid !== pid || !record.birth || processBirth(pid) !== record.birth) return { restarted: false, reason: 'OWNER_CHANGED' };
  // Stop only an owned, repeatedly unhealthy API process. This is not a mission action.
  process.kill(pid, 'SIGTERM');
  return { restarted: true, reason: 'OWNED_UNHEALTHY_CORE_TERMINATED', pid };
}
// Another reader can hold the receipt open for a moment on Windows; that must not abort the startup it describes.
export function renameWithRetry(from, to, { attempts = 20, waitMs = 100, rename = fs.renameSync } = {}) {
  for (let attempt = 1; ; attempt++) {
    try { return rename(from, to); }
    catch (error) {
      if (attempt >= attempts || !['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
}
function save(c, result) {
  const file = path.join(c.dataRoot || c.root, 'logs', 'startup', 'status.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(result, null, 2));
  renameWithRetry(file + '.tmp', file);
}
// The same semantic Nova checks are used for startup and later read-only inspection.
function novaReadiness(c) {
  const workplace = definitions(c).find(s => s.id === 'workplace');
  return [
    { ...workplace, id: 'nova-supervisor', accept: d => d.supervisedAgents?.nova?.supervised === true && d.supervisedAgents.nova.state === 'RUNNING' },
    { id: 'nova-session', token: c.env.JACO_WORKPLACE_TOKEN || '', url: c.env.JACO_WORKPLACE_URL + '/v1/agents', accept: d => (c.env.JACO_EXECUTOR === 'desktop-agentos' ? (d.agents || []).filter(a => a.requestedName === 'Desktop AgentOS') : [...(d.capabilityHosts || []), ...(d.agents || [])].filter(a => auraToolIdentity(a) === 'nova')).some(a => a.sessions?.some(s => ['READY', 'BUSY', 'AVAILABLE'].includes(s.status))) },
  ];
}
// HTTP delivery proof only: this does not claim that React has rendered on a device.
export async function inspectStaticUi(base, fetchImpl = fetch) {
  try {
    const origin = new URL(base);
    const get = pathname => fetchImpl(new URL(pathname, origin), { redirect: 'error', signal: AbortSignal.timeout(10000) });
    // The IDE lives at /ide since Aura's Operator Stage became the start page (2026-11-25); an older or slim
    // runtime still serves it at /.
    let root, html, script;
    for (const pathname of ['/ide', '/']) {
      root = await get(pathname);
      if (!root.ok) continue;
      if (!/text\/html/i.test(root.headers.get('content-type') || '')) continue;
      html = await root.text();
      script = html.match(/<script\b[^>]*\bsrc=["'](\/assets\/[^"'<>]+\.js)["']/i)?.[1];
      if (script && html.includes('id="root"')) break;
    }
    if (!root?.ok) return { state: 'UNAVAILABLE', reason: 'GUI_HTTP_' + root?.status };
    if (!/text\/html/i.test(root.headers.get('content-type') || '')) return { state: 'UNAVAILABLE', reason: 'GUI_NOT_HTML' };
    if (!script || !html.includes('id="root"')) return { state: 'UNAVAILABLE', reason: 'GUI_ENTRY_MISSING' };
    const asset = await get(script);
    const mime = asset.headers.get('content-type') || '';
    if (!asset.ok || !/(?:java|ecma)script/i.test(mime)) return { state: 'UNAVAILABLE', reason: 'GUI_SCRIPT_HTTP_' + asset.status };
    const body = await asset.text();
    if (!body.trim()) return { state: 'UNAVAILABLE', reason: 'GUI_SCRIPT_EMPTY' };
    return { state: 'HTTP_READY', entry: script };
  } catch (error) {
    return { state: 'UNAVAILABLE', reason: 'GUI_FETCH_FAILED:' + (error?.name || 'Error') };
  }
}
export async function inspectStatus(c, services = [...definitions(c), ...novaReadiness(c)]) {
  const startedAt = new Date().toISOString();
  const observed = await Promise.all(services.map(async s => {
    const p = await probe(s, c.env.GATEWAY_TOKEN);
    return { id: p.id, state: p.state, url: p.url, http: p.http ?? null, observedAt: new Date().toISOString() };
  }));
  // An injected, standalone service probe has no canonical installation to
  // reconcile. Only the real startup configuration requires the durable receipt.
  const canonical = Boolean(c?.root && c?.runtime && c?.ports);
  const startup = canonical ? readStartupEvidence(c.dataRoot || c.root) : null;
  const readiness = classifyStartupServices(observed);
  const ui = canonical && c.staticUi && observed.some(s => s.id === 'runtime' && s.state === 'READY') ? await inspectStaticUi(c.env.JACO_RUNTIME_URL) : null;
  const state = readiness === 'READY' && ((startup && !startup.ok) || (ui && ui.state !== 'HTTP_READY')) ? 'DEGRADED' : readiness;
  return { schema: 'jaco.local-startup/v1', state,
    startedAt, observedAt: new Date().toISOString(), runtime: c.runtime,
    scope: canonical
      ? 'fresh service readiness and canonical startup evidence; no task execution verified'
      : 'fresh service readiness only; no task execution verified',
    ...(startup ? { startup } : {}), ...(ui ? { ui } : {}), services: observed };
}
async function canBind(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}
async function nextFreePort(start, taken, isOccupied, bindable) {
  for (let port = start + 1; port <= Math.min(65535, start + 1000); port++) {
    if (taken.has(port) || await isOccupied(port) || !(await bindable(port))) continue;
    return port;
  }
  throw new Error(`NO_FREE_PORT:${start}`);
}
// A foreign process on a service port must never stop JACO and must never be stopped by it. Unhealthy
// listeners that JACO owns keep their port (the guardian recycles them); a foreign listener moves the
// service to the next free port, and the choice is persisted so every later process agrees.
// Optional helpers with unresolved ownership stay untouched. Do not reassign a
// port or spawn a second copy merely because a legacy receipt lacks birth data.
export function optionalOwnershipFailure(id, error) {
  return (id === 'chrome' || optionalStartupService(id)) &&
    (/^(PROCESS_OWNER_NOT_VERIFIED|PROCESS_RECORD_INVALID):/.test(error?.message || '') ||
      ['EPERM','EACCES'].includes(error?.code));
}
export async function resolveServicePorts(c, io = {}) {
  const isOccupied = io.occupied || (port => occupied(`http://127.0.0.1:${port}/`));
  const probeService = io.probe || (s => probe(s, c.env.GATEWAY_TOKEN));
  const owns = io.owns || ownsListener;
  const bindable = io.bindable || canBind;
  const checks = definitions(c).map(service => ({ key: service.id, service }));
  if (c.cdp) checks.push({ key: 'chrome', service: { id: 'chrome', url: `http://127.0.0.1:${c.ports.chrome}/json/version`, accept: d => Boolean(d.webSocketDebuggerUrl) } });
  const previous = { ...c.ports };
  const moves = [];
  for (const { key, service } of checks) {
    const port = c.ports[key];
    if ((await probeService(service)).state === 'READY') continue;
    if (!(await isOccupied(port))) continue;
    try { if (await owns(c, service)) continue; }
    catch (error) {
      if (!optionalOwnershipFailure(key, error) || !io.onOptionalBlocked) throw error;
      io.onOptionalBlocked(key);
      continue;
    }
    const next = await nextFreePort(port, new Set(Object.values(c.ports)), isOccupied, bindable);
    c.ports[key] = next;
    moves.push({ service: key, from: port, to: next });
  }
  if (!moves.length) return moves;
  const stored = readResolvedPorts(c.dataRoot);
  for (const m of moves) stored[m.service] = { requested: c.requestedPorts?.[m.service] ?? m.from, port: m.to };
  const file = resolvedPortsFile(c.dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify({ schema: 'jaco.resolved-ports/v1', updatedAt: new Date().toISOString(), ports: stored }, null, 2));
  renameWithRetry(file + '.tmp', file);
  portEnvironment(c.env, c.ports, previous);
  return moves;
}
// Start-up credentials are an internal IPC detail, never an operator setup step.
// Do not generate them for read-only status/preflight or before the exclusive start lock.
// Never silently replace an explicit invalid credential: another runtime may be using it.
export function provisionLocalStartupCredential(c) {
  const existing = String(c.env.GATEWAY_TOKEN || c.env.JACO_GATEWAY_TOKEN || '');
  if (existing) {
    if (existing.length < 24) throw new Error('GATEWAY_TOKEN_REQUIRED_MIN_24: configured credential is invalid');
    c.env.GATEWAY_TOKEN = existing;
    c.env.SEER_TOKEN = existing;
    return { provisioned: false };
  }
  const token = ensureGatewayToken(c.dataRoot || c.root, c.env);
  if (typeof token !== 'string' || token.length < 24) throw new Error('LOCAL_GATEWAY_CREDENTIAL_PROVISION_FAILED');
  c.env.JACO_GATEWAY_TOKEN = token;
  c.env.GATEWAY_TOKEN = token;
  c.env.SEER_TOKEN = token;
  return { provisioned: true };
}
export async function activate(c, { open = false } = {}) {
  if (fs.existsSync(path.join(c.dataRoot || c.root, '.jaco-emergency-stop.json'))) throw new Error('EMERGENCY_STOP_ACTIVE');
  if (!fs.existsSync(path.join(c.runtime, 'server.ts'))) throw new Error('RUNTIME_DIR_INVALID');
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('NODE_24_OR_NEWER_REQUIRED');
  if (!c.production) {
    try { createRequire(path.join(c.runtime, 'package.json')).resolve('tsx'); }
    catch { throw new Error('RUNTIME_DEPENDENCIES_MISSING:install runtime dependencies'); }
  }
  const dir = path.join(c.dataRoot || c.root, 'logs', 'startup'); fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, 'startup.lock');
  // Publish a complete PID atomically; a killed writer cannot leave a zero-byte lock.
  const publishLock = () => {
    const temporary = `${lock}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, String(process.pid), { flag: 'wx', mode: 0o600 });
      fs.linkSync(temporary, lock);
    } finally { fs.rmSync(temporary, { force: true }); }
  };
  try { publishLock(); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const pid = Number(fs.readFileSync(lock, 'utf8'));
    if (!Number.isInteger(pid) || pid < 1) throw new Error('STARTUP_LOCK_INVALID');
    try { process.kill(pid, 0); throw new Error('STARTUP_ALREADY_IN_PROGRESS'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
    // Refuse to remove a lock that changed after the liveness check.
    if (Number(fs.readFileSync(lock, 'utf8')) !== pid) throw new Error('STARTUP_LOCK_CHANGED');
    fs.unlinkSync(lock); publishLock();
  }
  const startedAt = new Date().toISOString();
  let installedGuiOpened = false;
  const result = { schema: 'jaco.local-startup/v1', runId: `${process.pid}-${Date.now()}`, startedAt, observedAt: startedAt, sequence: 0, state: 'STARTING', phase: 'preflight', runtime: c.runtime, services: [], expected: { browserAttachment: c.cdp }, browserAttachment: c.cdp ? 'PENDING' : 'NOT_REQUIRED', warnings: [] };
  const checkpoint = phase => { result.phase = phase; result.sequence++; result.observedAt = new Date().toISOString(); save(c, result); };
  try {
    const credential = provisionLocalStartupCredential(c);
    if (credential.provisioned) result.warnings.push('LOCAL_GATEWAY_CREDENTIAL_PROVISIONED');
    checkpoint('preflight');
    // Operators never edit ports: a foreign listener moves the service instead of blocking startup.
    const skippedOptional = new Set();
    const skipOptional = id => {
      if (skippedOptional.has(id)) return;
      skippedOptional.add(id);
      result.warnings.push(`OPTIONAL_PROCESS_OWNER_UNVERIFIED:${id}`);
    };
    const portMoves = await resolveServicePorts(c, { onOptionalBlocked: skipOptional });
    if (portMoves.length) {
      result.portResolutions = portMoves;
      for (const m of portMoves) console.log(`PORT_REASSIGNED ${m.service} ${m.from} -> ${m.to}`);
      if (c.tunnel && portMoves.some(m => m.service === 'runtime')) result.warnings.push('TUNNEL_INGRESS_PORT_CHANGED');
      checkpoint('ports-resolved');
    }
    // Reject foreign listeners before starting any optional helper.
    for (const service of [...definitions(c)].sort((a, b) => a.id === 'runtime' ? -1 : b.id === 'runtime' ? 1 : 0)) {
      if (skippedOptional.has(service.id)) continue;
      try {
      const observed = await probe(service, c.env.GATEWAY_TOKEN);
      // A different checkout of the same JACO release must not impersonate this installed product.
      if (c.dataRoot !== c.root && observed.state === 'READY' && !ownsListener(c, service)) {
        result.blocker = inspectPreflightListener(service, 'OTHER_JACO_INSTANCE_RUNNING');
        throw new Error(`OTHER_JACO_INSTANCE_RUNNING:${service.id}:stop old checkout before launching installed JACO (port ${result.blocker.port}, PID ${result.blocker.pids.join(',') || 'unknown'})`);
      }
      if (observed.state !== 'READY' && await occupied(service.url) && !ownsListener(c,service)) {
        if (!optionalStartupService(service.id)) throw new Error(`PORT_CONFLICT_OR_UNHEALTHY:${service.id}`);
        result.warnings.push(`OPTIONAL_PORT_CONFLICT:${service.id}`);
      }
      } catch (error) {
        if (!optionalOwnershipFailure(service.id, error)) throw error;
        skipOptional(service.id);
      }
    }
    let chromeAvailable = !c.cdp;
    if (c.cdp) {
      checkpoint('chrome');
      try {
        if (skippedOptional.has('chrome')) throw new Error('PROCESS_OWNER_NOT_VERIFIED:chrome');
        const chrome = { id: 'chrome', url: `http://127.0.0.1:${c.ports.chrome}/json/version`, accept: d => Boolean(d.webSocketDebuggerUrl) };
        if ((await probe(chrome)).state !== 'READY') {
          if (await occupied(chrome.url)) throw new Error('PORT_CONFLICT:chrome');
          const exe = chromeExecutable(c.env);
          if (!exe) throw new Error('CHROME_NOT_INSTALLED');
          if (!pendingProcess(c, 'chrome')) await launch(c, { id: 'chrome', cwd: c.root, cmd: exe, args: chromeLaunchArgs(c) });
          await waitReady(chrome, '', 30000);
        }
        chromeAvailable = true;
        result.chrome = 'READY';
      } catch (error) {
        // Chrome is optional for Core, Workplace and SEER: preserve the failure
        // as DEGRADED, without retrying or touching another user's Chrome.
        chromeAvailable = false;
        result.chrome = 'UNAVAILABLE';
        const known = ['CHROME_NOT_INSTALLED', 'CHROME_PROFILE_DIR_REQUIRED', 'PORT_CONFLICT:chrome'];
        result.warnings.push(known.includes(error?.message) ? error.message : 'CHROME_START_FAILED');
        checkpoint('chrome-degraded');
      }
    }
    const ollamaUrl = (c.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/v1\/?$/, '').replace(/\/$/, '');
    if (c.env.JACO_AURA_UNIFIED_RUNTIME !== '1' && (!c.env.JACO_MODEL_PROVIDER || c.env.JACO_MODEL_PROVIDER === 'ollama')) {
      const ollama = { id: 'ollama', url: ollamaUrl + '/api/tags', accept: d => Array.isArray(d.models) };
      if ((await probe(ollama)).state !== 'READY') {
        const local = new URL(ollamaUrl);
        if (!['127.0.0.1', 'localhost'].includes(local.hostname)) throw new Error('OLLAMA_REMOTE_NOT_READY');
        if (await occupied(ollama.url)) throw new Error('PORT_CONFLICT:ollama');
        const exe = ollamaExecutable(c.env);
        if (!exe) throw new Error('OLLAMA_NOT_INSTALLED');
        c.env.OLLAMA_HOST = local.host;
        if (!pendingProcess(c, 'ollama')) await launch(c, { id: 'ollama', cwd: c.root, cmd: exe, args: ['serve'] });
        await waitReady(ollama, '', 30000);
      }
      result.services.push({ id: 'ollama', state: 'READY', url: ollama.url });
    }
    for (const s of definitions(c)) {
      checkpoint(`service:${s.id}`);
      if (skippedOptional.has(s.id)) {
        result.services.push({ id: s.id, state: 'UNAVAILABLE', url: s.url });
        checkpoint(`degraded:${s.id}`);
        continue;
      }
      try {
      let state = await probe(s, c.env.GATEWAY_TOKEN);
      let child = null;
      if (state.state !== 'READY' && !chromeAvailable && ['novaBridge','cdp'].includes(s.id)) throw new Error('BROWSER_CHROME_UNAVAILABLE');
      if (state.state !== 'READY') {
        // The runtime owns SEER (JACO_SEER_HOST=runtime) and Workplace owns Nova. Never launch a second copy.
        if (s.id !== 'seer') {
          if (await occupied(s.url) && !ownsListener(c,s)) throw new Error(`PORT_CONFLICT_OR_UNHEALTHY:${s.id}`);
          const pending = pendingProcess(c, s.id);
          if (!pending) child = await launch(c, s);
          console.log(`${pending ? 'WAITING' : 'STARTED'} ${s.id} PID=${pending || child.pid}`);
        }
        state = await waitReady(s, c.env.GATEWAY_TOKEN, optionalStartupService(s.id) ? 30000 : 180000, { child });
      }
      result.services.push({ id: s.id, state: state.state, url: s.url }); console.log(`READY ${s.id}`);
      // Product GUI stays usable for first-run model onboarding even if later workers are DEGRADED.
      if (open && process.platform === 'win32' && c.dataRoot !== c.root && s.id === 'runtime' && !installedGuiOpened) {
        const browser = spawn('explorer.exe', [c.env.JACO_RUNTIME_URL], { windowsHide: true, detached: true, stdio: 'ignore' });
        browser.unref();
        installedGuiOpened = true;
      }
      if (s.id === 'runtime' && c.staticUi) {
        result.ui = await inspectStaticUi(c.env.JACO_RUNTIME_URL);
        console.log('GUI ' + result.ui.state + (result.ui.reason ? ' ' + result.ui.reason : '') + ' ' + c.env.JACO_RUNTIME_URL);
        if (result.ui.state !== 'HTTP_READY') result.warnings.push(result.ui.reason);
      }
      checkpoint(`ready:${s.id}`);
      } catch (error) {
        if (!optionalStartupService(s.id)) throw error;
        result.services.push({ id: s.id, state: 'UNAVAILABLE', url: s.url });
        result.warnings.push(`OPTIONAL_SERVICE_UNAVAILABLE:${s.id}:${String(error?.message || error).slice(0, 200)}`);
        checkpoint(`degraded:${s.id}`);
      }
    }
    checkpoint('nova');
    let novaReady = true;
    for (const check of novaReadiness(c)) {
      checkpoint(`service:${check.id}`);
      console.log(`WAITING ${check.id}`);
      try {
        await waitReady(check, c.env.GATEWAY_TOKEN, 30000);
        console.log(`READY ${check.id}`);
      } catch (error) {
        // Executor readiness degrades startup; it never blocks Desktop/Link.
        novaReady = false;
        result.warnings.push(`OPTIONAL_SERVICE_UNAVAILABLE:${check.id}:${String(error?.message || error).slice(0, 200)}`);
        checkpoint(`degraded:${check.id}`);
        break;
      }
    }
    result.services.push({ id: 'nova', state: novaReady ? 'READY' : 'UNAVAILABLE', owner: 'workplace' });
    if (c.cdp) {
      checkpoint('browser-attachment');
      if (!chromeAvailable) {
        result.browserAttachment = 'UNAVAILABLE';
        result.warnings.push('BROWSER_CHROME_UNAVAILABLE');
      } else {
        try {
          const base = `http://127.0.0.1:${c.ports.chrome}`;
          const tabsResponse = await fetch(base + '/json/list', { signal: AbortSignal.timeout(5000) });
          const tabs = await tabsResponse.json();
          if (!tabsResponse.ok || !Array.isArray(tabs)) throw new Error('CHROME_TARGET_LIST_INVALID');
          let target = tabs.find(t => { try { const u = new URL(t.url); return t.type === 'page' && Boolean(t.id && t.webSocketDebuggerUrl) && ['127.0.0.1','localhost'].includes(u.hostname) && Number(u.port) === c.ports.runtime; } catch { return false; } });
          if (!target) {
            const created = await fetch(base + '/json/new?' + encodeURI(c.env.JACO_RUNTIME_URL), { method: 'PUT', signal: AbortSignal.timeout(5000) });
            target = await created.json();
            if (!created.ok || !target.webSocketDebuggerUrl) throw new Error('CHROME_TARGET_CREATE_FAILED');
          }
          const payload = browserAttachPayload(target, c.ports.chrome);
          const response = await fetch(c.env.JACO_RUNTIME_URL + '/api/continuum/browser/attach', { method: 'POST', headers: { 'content-type': 'application/json', 'x-gateway-token': c.env.GATEWAY_TOKEN }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
          const attached = await response.json().catch(() => null);
          if (!response.ok || attached?.success !== true || attached.session?.attached !== true || attached.session?.targetId !== payload.targetId) throw new Error('BROWSER_ATTACHMENT_FAILED');
          result.browserAttachment = 'ATTACHED';
        } catch (error) {
          result.browserAttachment = 'FAILED';
          const known = ['CHROME_TARGET_LIST_INVALID', 'CHROME_TARGET_CREATE_FAILED', 'CHROME_TARGET_ID_INVALID', 'BROWSER_ATTACHMENT_FAILED'];
          result.warnings.push(known.includes(error?.message) ? error.message : 'BROWSER_ATTACHMENT_FAILED');
        }
      }
      checkpoint(result.browserAttachment === 'ATTACHED' ? 'browser-attached' : 'browser-degraded');
    }
    if (c.tunnel) {
      checkpoint('tunnel');
      try {
      const config = path.resolve(c.root, c.env.JACO_TUNNEL_CONFIG || 'logs/cloudflared-config.yml');
      if (!fs.existsSync(config)) throw new Error('TUNNEL_CONFIGURATION_MISSING');
      // A tunnel is a single long-lived service. Query process ownership before spawn.
      const running = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$items=@(Get-CimInstance Win32_Process -Filter \"Name='cloudflared.exe'\" | ForEach-Object { $_.CommandLine }); ConvertTo-Json -InputObject $items -Compress"], { encoding: 'utf8', windowsHide: true }).trim());
      const matches = running.filter(command => tunnelCommandMatches(command, config));
      if (running.length && !matches.length) throw new Error('TUNNEL_OWNER_NOT_VERIFIED');
      if (matches.length > 1) throw new Error('DUPLICATE_TUNNEL_PROCESSES');
      if (matches.length === 0) {
        const exe = executable(c.env, c.env.JACO_CLOUDFLARED_EXECUTABLE, 'cloudflared.exe', [c.env.ProgramFiles, c.env['ProgramFiles(x86)']].filter(Boolean).map(p => path.join(p, 'cloudflared/cloudflared.exe')));
        if (!exe) throw new Error('CLOUDFLARED_NOT_INSTALLED');
        await launch(c, { id: 'tunnel', cwd: c.root, cmd: exe, args: ['tunnel', '--config', config, 'run'] });
      }
      result.tunnel = 'PROCESS_PRESENT_PUBLIC_REACHABILITY_UNVERIFIED';
      } catch {
        result.tunnel = 'UNAVAILABLE';
        result.warnings.push('OPTIONAL_SERVICE_UNAVAILABLE:tunnel');
        checkpoint('tunnel-degraded');
      }
    }
    result.state = result.warnings.length || (c.cdp && result.browserAttachment !== 'ATTACHED') ? 'DEGRADED' : 'READY'; result.completedAt = new Date().toISOString(); checkpoint('complete');
    if (open && process.platform === 'win32' && !installedGuiOpened) { const child = spawn('explorer.exe', [c.env.JACO_RUNTIME_URL], { windowsHide: true, detached: true, stdio: 'ignore' }); child.unref(); }
    return result;
  } catch (error) { result.state = 'BLOCKED'; result.error = error.message; result.completedAt = new Date().toISOString(); checkpoint(result.phase); throw error; }
  finally { if (fs.existsSync(lock) && fs.readFileSync(lock, 'utf8') === String(process.pid)) fs.unlinkSync(lock); }
}
export async function main(args = process.argv.slice(2)) {
  const runtimeArg = args.indexOf('--runtime');
  if (runtimeArg >= 0 && (!args[runtimeArg + 1] || args[runtimeArg + 1].startsWith('--'))) throw new Error('RUNTIME_ARGUMENT_REQUIRED');
  const c = configuration(ROOT, process.env, runtimeArg >= 0 ? { JACO_RUNTIME_DIR: args[runtimeArg + 1] } : {});
  if (args.includes('--preflight')) return { schema: 'jaco.startup-preflight/v1', emergencyStop: fs.existsSync(path.join(c.dataRoot || c.root, '.jaco-emergency-stop.json')), runtimePresent: fs.existsSync(path.join(c.runtime, 'server.ts')), runtime: c.runtime, scope: 'read only; no children launched' };
  if (args.includes('--status')) return inspectStatus(c);
  return activate(c, { open: args.includes('--open') });
}
if (process.env.JACO_LITE !== '1' && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then(r => {
  console.log(JSON.stringify(r, null, 2));
  // Preflight is read-only and has no READY state. Only startup/status results
  // should influence the command exit code.
  if (r.schema === 'jaco.local-startup/v1' && r.state !== 'READY') process.exitCode = 1;
}).catch(e => {
  console.error(e.message);
  const dir = path.join(process.env.JACO_DATA_DIR || ROOT, 'logs/startup');
  try { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(path.join(dir, 'launcher.err.log'), `${new Date().toISOString()} BLOCKED ${e.message}\n`); }
  catch { console.error('STARTUP_ERROR_LOG_UNAVAILABLE'); }
  process.exitCode = 1;
});
