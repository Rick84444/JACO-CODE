// Developer secrets (provider token, Skyfire seller key) in the OS credential store; never printed or logged.
// Windows: DPAPI (CurrentUser) through PowerShell ProtectedData, ciphertext in secrets.dpapi.json.
// macOS: `security` keychain (service jaco-agent). Linux: `secret-tool` (libsecret).
// Fallback: secrets.json with mode 0600 and a printed warning.
// Secret values reach child processes only on stdin, never as command-line arguments.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { agentHome, ensureHome, readJson, writeJsonAtomic } from './state.mjs';

const SERVICE = 'jaco-agent';
const NAME_RE = /^[a-z0-9-]{1,64}$/;

function checkName(name) {
  if (!NAME_RE.test(String(name))) throw new Error('SECRET_NAME_INVALID');
}

function backendFor(env) {
  const forced = env.JACO_AGENT_SECRET_BACKEND;
  if (forced) {
    if (!['dpapi', 'keychain', 'secret-tool', 'file'].includes(forced)) throw new Error('SECRET_BACKEND_UNKNOWN');
    return forced;
  }
  if (process.platform === 'win32') return 'dpapi';
  if (process.platform === 'darwin') return 'keychain';
  if (process.platform === 'linux') return 'secret-tool';
  return 'file';
}

function run(cmd, args, input) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); } catch (error) { resolve({ status: -1, stdout: '', error }); return; }
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (c) => { stdout += c; });
    child.stderr.resume(); // stderr is discarded: it could echo input on some tools
    child.on('error', (error) => resolve({ status: -1, stdout: '', error }));
    child.on('close', (status) => resolve({ status, stdout }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

// --- Windows DPAPI -------------------------------------------------------------------------------------------
const PS_PREFIX = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"
  + '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());'
  + '$s=[System.Security.Cryptography.DataProtectionScope]::CurrentUser;';
const PROTECT = PS_PREFIX + '$o=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,$s);[Console]::Out.Write([Convert]::ToBase64String($o))';
const UNPROTECT = PS_PREFIX + '$o=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,$s);[Console]::Out.Write([Convert]::ToBase64String($o))';
const encoded = (script) => Buffer.from(script, 'utf16le').toString('base64');

async function dpapi(script, b64) {
  const res = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(script)], b64);
  if (res.error) throw res.error;
  if (res.status !== 0 || !res.stdout.trim()) throw new Error('DPAPI_FAILED');
  return res.stdout.trim();
}

const dpapiBackend = {
  file: (home) => join(home, 'secrets.dpapi.json'),
  async save(home, name, value) {
    const cipher = await dpapi(PROTECT, Buffer.from(value, 'utf8').toString('base64'));
    const map = readJson(this.file(home), {});
    map[name] = cipher;
    writeJsonAtomic(this.file(home), map);
  },
  async load(home, name) {
    const cipher = readJson(this.file(home), {})[name];
    if (!cipher) return null;
    return Buffer.from(await dpapi(UNPROTECT, cipher), 'base64').toString('utf8');
  },
  async remove(home, name) {
    const map = readJson(this.file(home), {});
    if (!(name in map)) return;
    delete map[name];
    writeJsonAtomic(this.file(home), map);
  },
};

// --- macOS keychain ------------------------------------------------------------------------------------------
const quote = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const keychainBackend = {
  async save(_home, name, value) {
    if (/[\r\n]/.test(value)) throw new Error('SECRET_VALUE_INVALID');
    // `security -i` reads the command from stdin, so the value is not visible in the process list.
    const res = await run('security', ['-i'], `add-generic-password -U -s ${SERVICE} -a ${quote(name)} -w ${quote(value)}\n`);
    if (res.status !== 0 || res.error) throw new Error('KEYCHAIN_FAILED');
  },
  async load(_home, name) {
    const res = await run('security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w']);
    if (res.error) throw res.error;
    if (res.status === 44) return null; // errSecItemNotFound
    if (res.status !== 0) throw new Error('KEYCHAIN_FAILED');
    return res.stdout.replace(/\r?\n$/, '');
  },
  async remove(_home, name) {
    await run('security', ['delete-generic-password', '-s', SERVICE, '-a', name]);
  },
};

// --- Linux libsecret -----------------------------------------------------------------------------------------
const secretToolBackend = {
  async save(_home, name, value) {
    const res = await run('secret-tool', ['store', '--label', `${SERVICE} ${name}`, 'service', SERVICE, 'name', name], value);
    if (res.status !== 0 || res.error) throw new Error('SECRET_TOOL_FAILED');
  },
  async load(_home, name) {
    const res = await run('secret-tool', ['lookup', 'service', SERVICE, 'name', name]);
    if (res.error) throw res.error;
    if (res.status !== 0 || res.stdout === '') return null;
    return res.stdout.replace(/\r?\n$/, '');
  },
  async remove(_home, name) {
    await run('secret-tool', ['clear', 'service', SERVICE, 'name', name]);
  },
};

// --- Fallback file -------------------------------------------------------------------------------------------
const fileBackend = {
  file: (home) => join(home, 'secrets.json'),
  async save(home, name, value) {
    const map = readJson(this.file(home), {});
    map[name] = value;
    writeJsonAtomic(this.file(home), map, 0o600);
  },
  async load(home, name) {
    const v = readJson(this.file(home), {})[name];
    return typeof v === 'string' ? v : null;
  },
  async remove(home, name) {
    const map = readJson(this.file(home), {});
    if (!(name in map)) return;
    delete map[name];
    writeJsonAtomic(this.file(home), map, 0o600);
  },
};

const BACKENDS = { dpapi: dpapiBackend, keychain: keychainBackend, 'secret-tool': secretToolBackend, file: fileBackend };
const defaultWarn = (m) => process.stderr.write(`${m}\n`);

export function secretBackendName({ env = process.env } = {}) {
  return backendFor(env);
}

export async function saveSecret(name, value, { env = process.env, warn = defaultWarn } = {}) {
  checkName(name);
  if (typeof value !== 'string' || value.length === 0 || value.length > 16384) throw new Error('SECRET_VALUE_INVALID');
  const home = ensureHome(agentHome(env));
  const kind = backendFor(env);
  if (kind !== 'file') {
    try {
      await BACKENDS[kind].save(home, name, value);
      await fileBackend.remove(home, name); // no stale plaintext copy next to the protected one
      return kind;
    } catch (e) {
      warn(`warning: the OS credential store (${kind}) is unavailable (${e.code || e.message}).`);
    }
  }
  warn(`warning: storing ${name} in ${fileBackend.file(home)} (file mode 0600, not encrypted).`);
  await fileBackend.save(home, name, value);
  return 'file';
}

export async function loadSecret(name, { env = process.env } = {}) {
  checkName(name);
  const home = agentHome(env);
  const kind = backendFor(env);
  if (kind !== 'file') {
    try {
      const v = await BACKENDS[kind].load(home, name);
      if (v !== null) return v;
    } catch (e) {
      // Only a missing tool falls back to the file; a store that exists but fails is reported, not hidden.
      if (e.code !== 'ENOENT') throw new Error(`SECRET_STORE_FAILED: ${kind}`);
    }
  }
  return fileBackend.load(home, name);
}

export async function deleteSecret(name, { env = process.env } = {}) {
  checkName(name);
  const home = agentHome(env);
  const kind = backendFor(env);
  if (kind !== 'file') { try { await BACKENDS[kind].remove(home, name); } catch { /* best effort */ } }
  await fileBackend.remove(home, name);
}
