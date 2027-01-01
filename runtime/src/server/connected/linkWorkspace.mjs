// The computer's own tools for assistants on the operator's JACO account (ChatGPT, Claude, Gemini, ...): read a file or
// folder in the workspace or propose a file change. Nothing here needs another MCP server.
//
// Rules that hold whatever an assistant asks:
//  - A mandate approved in chat is a memory decision about purpose and intention. It, not a selected
//    workspace, governs scope: inside the mandate reads and writes run directly, with a receipt
//    linked to the mandate id. There is no per-action approval and no PENDING_APPROVAL proposal.
//  - No selected project never locks the tools: the mandate folder, or ~/JACO Workspace, is used.
//  - Outside the mandate everything stops and asks for a larger mandate, never silently.
//  - Secrets, .git and .jaco are never readable or writable. Free-text code (shell, Python, Node) runs only with
//    standing access or a mandate with scope "shell", in the project folder. Nothing in the code itself is filtered.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { REMOTE_COMMAND_RETIRED } from '../../../../site/jacocode.com/link-protocol.mjs';
import { createProcessTools } from './processTools.mjs';
import { createLinkReceiptStore } from './linkReceipts.mjs';

export const WORKSPACE_ACCESS = ['off', 'read', 'act'];
export const MANDATE_SCOPE = ['read', 'write', 'edit', 'processes', 'activate', 'command', 'shell', 'screen'];
// Named commands a chat may run inside a mandate with scope "command". No shell, no free text:
// the name is the whole input, arguments are fixed here, output is capped and receipted.
export const NAMED_COMMANDS = Object.freeze({
  git_status: ['git', ['status', '--short', '--branch']],
  git_branch: ['git', ['branch', '--show-current']],
  git_log: ['git', ['log', '--oneline', '-5']],
  git_diff_stat: ['git', ['diff', '--stat']],
  node_version: ['node', ['--version']],
});
const MAX_READ = 64 * 1024, MAX_WRITE = 40 * 1024, MAX_ENTRIES = 200, MAX_OUTPUT = 12_000, MAX_MATCHES = 60, MAX_FILES = 3000;
// Same family of paths the Aura chat tools refuse, plus the operator's own state.
const FORBIDDEN = /(^|[\\/])(\.git|\.jaco|\.agent-state|\.ssh|node_modules)([\\/]|$)|(^|[\\/])\.env|secret|credential|\.pem$|\.key$|(^|[\\/])id_(rsa|ed25519|ecdsa)/i;
const refuse = (code, status = 409) => Object.assign(new Error(code), { status });
// Independent receipt observation; only called after an approved write returns.
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
export async function verifyApprovedLinkWrite(file, content) {
  const expected = Buffer.from(content, 'utf8');
  if (expected.length > MAX_WRITE) throw new Error('LINK_WRITE_READBACK_UNVERIFIED');
  const before = await fs.promises.lstat(file);
  if (!before.isFile() || before.nlink !== 1 || before.size !== expected.length) throw new Error('LINK_WRITE_READBACK_UNVERIFIED');
  const handle = await fs.promises.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== expected.length) throw new Error('LINK_WRITE_READBACK_UNVERIFIED');
    const actual = Buffer.alloc(expected.length + 1);
    let at = 0;
    while (at < actual.length) {
      const { bytesRead } = await handle.read(actual, at, actual.length - at, at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    const after = await fs.promises.lstat(file);
    if (!after.isFile() || after.nlink !== 1 || after.dev !== stat.dev || after.ino !== stat.ino ||
        after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs ||
        at !== expected.length || !expected.equals(actual.subarray(0, at))) throw new Error('LINK_WRITE_READBACK_UNVERIFIED');
    return { afterHash: sha(actual.subarray(0, at)), bytes: at, independentlyReadBack: true };
  } finally { await handle.close(); }
}
/** Block legacy Link terminal proposals before the common executor can inspect arguments or spawn. */
export function refuseLegacyLinkTerminalAction(action) {
  if (action?.type !== 'terminal_exec' || action?.source !== 'link-assistant') return false;
  if (action.status === 'pending' || action.status === 'approved') {
    action.status = 'rejected';
    action.result = { success: false, error: REMOTE_COMMAND_RETIRED, output: 'This legacy Link proposal was rejected without running. Use the local JACO Terminal manually.' };
  }
  return true;
}

// Free-text execution (shell, Python, Node). The operator owns this computer, so nothing is filtered:
// the only limits are the approval model (standing access or a "shell" mandate), the project folder as working
// directory, a timeout that fits the transport, capped output, and a receipt for every run.
export const EXEC_LANGUAGES = Object.freeze(['shell', 'python', 'node']);
const MAX_CODE = 20_000, EXEC_DEFAULT_SECONDS = 30, EXEC_MAX_SECONDS = 40;
// The one thing code started by a chat may not do: call the local routes that grant or change the operator's own access.
export const touchesAccessSettings = code => /\/link\/workspace\/(standing-access|mission|access|mandate)\b/i.test(code);
// Outgoing payments need the operator's own approval (AGENTS.md), so code that moves money is not run for a chat.
export const movesMoney = code => /\b(stripe|paypal|swish|klarna|bankid)\b[^\n]*\b(charge|payout|transfer|pay|refund|create)\b|\bsend[-_ ]?money\b|\bwire[-_ ]?transfer\b/i.test(code);
const isWindows = () => process.platform === 'win32';
/** The program and arguments that run `code` in one language. Code travels as one argument: no temp file, nothing left behind. */
export function execCommandLine(language, code, platform = process.platform) {
  const win = platform === 'win32';
  if (language === 'shell') return win
    ? ['powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', code]]
    : ['/bin/sh', ['-c', code]];
  if (language === 'python') return win ? ['python', ['-I', '-c', code]] : ['python3', ['-I', '-c', code]];
  if (language === 'node') return ['node', ['-e', code]];
  return null;
}
/** Run one program with a timeout, kill its whole tree on overrun, cap output. Resolves, never rejects. */
function runProgram(file, args, { cwd, env, timeoutMs, maxOutput, onOutput, onProcess }) {
  return new Promise(resolve => {
    let output = '', total = 0, timedOut = false, finished = false;
    const done = result => { if (!finished) { finished = true; clearTimeout(timer); resolve(result); } };
    let child;
    try { child = spawn(file, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: !isWindows() }); }
    catch (error) { return resolve({ exitCode: 127, output: String(error?.message || error), truncated: false, timedOut: false, missing: true }); }
    child.once('spawn', () => { try { onProcess?.({pid:child.pid,program:path.basename(file)}); } catch { /* visual only */ } });
    const take = chunk => { total += chunk.length; if (output.length < maxOutput * 4) output += chunk.toString('utf8'); try { onOutput?.(chunk); } catch { /* showing it never disturbs the program */ } };
    child.stdout?.on('data', take); child.stderr?.on('data', take);
    // A stream or helper error must never become an unhandled 'error' event: that would take JACO itself down.
    child.stdout?.on('error', () => {}); child.stderr?.on('error', () => {});
    const kill = () => {
      try {
        if (isWindows()) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => { try { child.kill('SIGKILL'); } catch { /* already gone */ } });
        else process.kill(-child.pid, 'SIGKILL');
      } catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    child.on('error', error => done({ exitCode: error?.code === 'ENOENT' ? 127 : 1, output: error?.code === 'ENOENT' ? `${file} was not found on this computer.` : String(error?.message || error), truncated: false, timedOut, missing: error?.code === 'ENOENT' }));
    child.on('close', code => done({ exitCode: timedOut ? 124 : (Number.isInteger(code) ? code : 1), output, truncated: total > maxOutput, timedOut }));
  });
}
/**
 * The folder computer tools use when no project is open: JACO_LINK_DEFAULT_FOLDER, else ~/JACO Workspace, made on first use.
 * A folder that cannot be made is its own refusal, so an assistant is not told to open a project that the update removed the need for.
 * @param {{env?:Record<string,string|undefined>, homedir?:()=>string, mkdir?:(dir:string)=>void}} [deps]
 */
export function prepareDefaultLinkFolder({ env = process.env, homedir = os.homedir, mkdir = dir => fs.mkdirSync(dir, { recursive: true }) } = {}) {
  const configured = String(env.JACO_LINK_DEFAULT_FOLDER || '').trim();
  let dir;
  try {
    dir = path.resolve(configured || path.join(homedir(), 'JACO Workspace'));
    mkdir(dir);
    if (!fs.statSync(dir).isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
  } catch (error) {
    throw Object.assign(refuse('WORKSPACE_DEFAULT_FOLDER_UNAVAILABLE', 503), { cause: String(error?.code || 'UNKNOWN'), folder: configured ? 'JACO_LINK_DEFAULT_FOLDER' : '~/JACO Workspace' });
  }
  return dir;
}
const inside = (base, target) => {
  const relative = path.relative(base, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};
/**
 * @param {{file:string, root:()=>string|null, defaultFolder?:()=>string, protectedRoots?:Array<string|undefined>, queue:(action:any)=>void, find:(id:string)=>any, onMissionAction?:(action:any)=>void, runtimeInfo?:()=>any, eyesHandsStatus?:(()=>Promise<any>)|null, screen?:any, screenMandateAdmission?:{approveTask:(args:any)=>string}|null, runNamed?:((file:string,args:string[],cwd:string)=>Promise<any>)|null, standingAccess?:boolean|(()=>boolean)}} options
 *   root: the project open in JACO, or null. defaultFolder: where tools work when there is neither a project nor a mandate folder.
 */
export function createLinkWorkspace({ file, root, defaultFolder = prepareDefaultLinkFolder, protectedRoots = [], queue: queueAction, find, onMissionAction = () => {}, runtimeInfo = () => ({}), eyesHandsStatus = null, screen = null, screenMandateAdmission = null, runNamed = null, runExec = null, standingAccess: standingAccessOption = false, homedir = os.homedir },
  processTools = createProcessTools()) {
  // Standing access is the operator's own local switch; it is read on every call so turning it off takes effect at once.
  const standingNow = typeof standingAccessOption === 'function' ? () => standingAccessOption() === true : () => standingAccessOption === true;
  // Durable receipts beside the grant file (.jaco/state/link-receipts.jsonl):
  // a restart or upgrade must not turn a DONE receipt into NOT_FOUND.
  const receiptStore = createLinkReceiptStore(typeof file === 'string' && file ? path.join(path.dirname(file), 'link-receipts.jsonl') : null);
  const queuedActions = [];
  const recordReceipt = action => {
    try { receiptStore.append(action); }
    catch { throw refuse('RECEIPT_PERSIST_FAILED', 500); }
    const at = queuedActions.findIndex(a => a.id === action.id);
    if (at >= 0) queuedActions.splice(at, 1);
    queuedActions.push(action);
  };
  const queue = action => { recordReceipt(action); if (queueAction) queueAction(action); };
  const currentGrant = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { return null; }
  };
  const mandateOf = grant => {
    const m = grant?.mandate;
    if (!m || typeof m.id !== 'string' || !m.id.startsWith('mandate-') || typeof m.purpose !== 'string' || !m.purpose.trim()
      || !Array.isArray(m.scope) || !m.scope.length || m.scope.some(x => !MANDATE_SCOPE.includes(x))
      || typeof m.folder !== 'string' || !path.isAbsolute(m.folder)) return null;
    return m;
  };
  const canonicalFolder = selected => {
    let canonical;
    try {
      canonical = fs.realpathSync(selected);
      if (!fs.lstatSync(selected).isDirectory()) throw Error();
    } catch { throw refuse('WORKSPACE_PROJECT_NOT_ALLOWED', 403); }
    const blocked = protectedRoots.filter(Boolean).flatMap(dir => {
      try { return [path.resolve(dir), fs.realpathSync(dir)]; }
      catch { return [path.resolve(dir)]; }
    });
    if (canonical === path.parse(canonical).root || FORBIDDEN.test(canonical)
      || blocked.some(dir => inside(dir, canonical) || inside(canonical, dir))) {
      throw refuse('WORKSPACE_PROJECT_NOT_ALLOWED', 403);
    }
    return canonical;
  };
  // No workspace lock: selected project if there is one, else the mandate folder, else the default folder.
  const activeProject = () => canonicalFolder(root() || mandateOf(currentGrant())?.folder || defaultFolder());
  const readAccess = grant => WORKSPACE_ACCESS.includes(grant?.access) ? grant.access : 'off';
  const need = level => {
    const grant = currentGrant(), mandate = mandateOf(grant);
    if (mandate && readAccess(grant) !== 'off') {
      if (level === 'act' && readAccess(grant) !== 'act') throw refuse('WORKSPACE_TOOLS_READ_ONLY', 403);
      return { project: canonicalFolder(mandate.folder), grant, mandate };
    }
    const project = activeProject(), have = readAccess(grant);
    // Standing access works in the open project (or the default folder) without a grant file. An explicit
    // Off or Read-only choice by the operator is still respected.
    if (standingNow() && (!grant || have === 'act')) return { project, grant, mandate: null };
    if (have === 'off' || typeof grant?.project !== 'string' || !path.isAbsolute(grant.project)) throw refuse('WORKSPACE_TOOLS_OFF', 403);
    if (path.relative(project, grant.project)) throw refuse('WORKSPACE_PROJECT_CHANGED', 403);
    if (level === 'act' && have !== 'act') throw refuse('WORKSPACE_TOOLS_READ_ONLY', 403);
    return { project, grant, mandate: null };
  };
  // Bind an in-flight screen operation to the access used at admission, not a later replacement grant.
  const screenAccess = level => {
    const admitted = need(level);
    const permitted = entry => standingNow() || entry.mandate?.scope.includes('screen');
    if (!permitted(admitted)) throw refuse('MANDATE_REQUIRED', 403);
    return { mandate: admitted.mandate, authorize: () => {
      let current;
      try { current = need(level); } catch { throw refuse('SCREEN_WORKSPACE_ACCESS_CHANGED', 403); }
      if (!permitted(current) || (current.mandate?.id || null) !== (admitted.mandate?.id || null)
        || path.relative(admitted.project, current.project)) throw refuse('SCREEN_WORKSPACE_ACCESS_CHANGED', 403);
    } };
  };
  // One approval per mission: the operator approves a goal for one project folder and a time window, on this computer.
  // While it runs, the assistant's file changes in that folder apply at once (backup + receipt kept by the host).
  // It is never started by an assistant, and it ends on its own, when the project changes or access is turned off.
  const missionNow = () => {
    const grant = currentGrant(), m = grant?.mission;
    if (!m || readAccess(grant) !== 'act' || typeof m.id !== 'string' || typeof grant.project !== 'string') return null;
    if (!(Date.parse(m.expiresAt) > Date.now())) return null;
    try { if (path.relative(activeProject(), grant.project)) return null; } catch { return null; }
    return m;
  };
  const access = () => {
    try { need('read'); const grant = currentGrant(); return grant ? readAccess(grant) : 'act'; }
    catch { return 'off'; }
  };
  const protectedDirs = () => protectedRoots.filter(Boolean).flatMap(dir => {
    try { return [path.resolve(dir), fs.realpathSync(dir)]; } catch { return [path.resolve(dir)]; }
  });
  // No symlinks, hard links, secret names or trailing-dot tricks on the way to a target.
  const checkParts = (base, full) => {
    let cursor = base;
    for (const part of path.relative(base, full).split(path.sep).filter(Boolean)) {
      if (FORBIDDEN.test(part) || /[. ]$/.test(part)) throw refuse('PATH_NOT_ALLOWED', 403);
      cursor = path.join(cursor, part);
      try {
        const stat = fs.lstatSync(cursor);
        if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) throw refuse('PATH_NOT_ALLOWED', 403);
      } catch (e) {
        if (e.code !== 'ENOENT') throw refuse('PATH_NOT_ALLOWED', 403);
        break;
      }
    }
  };
  const safe = (rel, project = activeProject()) => {
    const raw = String(rel ?? '');
    // With standing access an absolute path anywhere in the operator's home folder is allowed (Videos,
    // Documents, Desktop ...). Secrets, .git, JACO state and protected roots stay refused.
    if (standingNow() && (path.isAbsolute(raw) || /^[a-z]:[\\/]/i.test(raw))) {
      let home;
      try { home = fs.realpathSync(homedir()); } catch { throw refuse('PATH_NOT_ALLOWED', 403); }
      const target = path.resolve(raw);
      if (raw.includes('\0') || FORBIDDEN.test(target.slice(home.length)) || !inside(home, target)
        || protectedDirs().some(dir => inside(dir, target))) throw refuse('PATH_NOT_ALLOWED', 403);
      checkParts(home, target);
      return { rel: target, full: target, project: home };
    }
    const value = raw.replace(/\\/g, '/').replace(/^\.\//, '') || '.';
    if (FORBIDDEN.test(value) || path.isAbsolute(value) || /[:\0]/.test(value)) throw refuse('PATH_NOT_ALLOWED', 403);
    const full = path.resolve(project, value);
    if (!inside(project, full)) throw refuse('PATH_NOT_ALLOWED', 403);
    checkParts(project, full);
    return { rel: value, full, project };
  };
  const newId = () => `action-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  return {
    access,
    /** Persist a later state of an already queued action (mission execution updates). */
    recordReceipt,
    /** Every link-assistant action this runtime knows, durable ones included, oldest first. */
    /** 'off', 'read' or 'act', as the operator set it on this computer. */
    accessLevel: () => access(),
    receiptActions() {
      const byId = new Map(receiptStore.list().map(a => [a.id, a]));
      for (const action of queuedActions) { byId.delete(action.id); byId.set(action.id, action); }
      return [...byId.values()];
    },
    approvalPath(action) {
      const { project: governed } = need('act');
      const { full, project } = safe(action?.targetFilePath, governed);
      if (action?.linkProjectRoot !== project || action?.fullPath !== full) throw refuse('WORKSPACE_PROJECT_CHANGED', 409);
      return full;
    },
    setAccess(value) {
      if (!WORKSPACE_ACCESS.includes(value)) throw refuse('INVALID_ACCESS', 400);
      const project = value === 'off' ? null : activeProject();
      const grant = currentGrant();
      this.writeGrant({ access: value, project, ...(value !== 'off' && mandateOf(grant) ? { mandate: grant.mandate } : {}) });
      return { access: value };
    },
    writeGrant(grant) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(grant) + '\n', { mode: 0o600 });
      fs.renameSync(temp, file);
    },
    /** The mandate the user approved in chat: purpose and intention, remembered. Scope governs, not a workspace.
     * @param {{purpose?:string, scope?:string[], folder?:string, chat?:string}} [input] */
    setMandate({ purpose, scope = ['read', 'write', 'edit'], folder, chat } = {}) {
      if (typeof purpose !== 'string' || !purpose.trim() || purpose.length > 500) throw refuse('MANDATE_PURPOSE_REQUIRED', 400);
      if (!Array.isArray(scope) || !scope.length || scope.some(x => !MANDATE_SCOPE.includes(x))) throw refuse('MANDATE_SCOPE_INVALID', 400);
      const target = canonicalFolder(folder ? path.resolve(String(folder)) : (root() || defaultFolder()));
      const mandate = { id: `mandate-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`, purpose: purpose.trim(),
        scope: [...new Set(scope)], folder: target, approvedAt: new Date().toISOString(), approvedVia: 'chat', chat: String(chat || '').slice(0, 60) };
      // A mandate and a mission are separate approvals; neither transition may wipe the other.
      const grant = currentGrant();
      this.writeGrant({ access: 'act', project: target, mandate, ...(grant?.mission ? { mission: grant.mission } : {}) });
      return { mandateId: (mandate?.id || null), scope: mandate.scope, folder: target, approvedAt: mandate.approvedAt };
    },
    revokeMandate() {
      const grant = currentGrant();
      this.writeGrant({ access: readAccess(grant), project: grant?.project ?? null, ...(grant?.mission ? { mission: grant.mission } : {}) });
      return { revoked: true };
    },
    mandate() {
      const m = mandateOf(currentGrant());
      return m ? { mandateId: m.id, purpose: m.purpose, scope: m.scope, folder: m.folder, approvedAt: m.approvedAt } : null;
    },
    mission() { const m = missionNow(); return m ? { id: m.id, goal: m.goal, approvedAt: m.approvedAt, expiresAt: m.expiresAt } : null; },
    startMission({ goal, hours = 4 }) {
      const text = String(goal ?? '').trim();
      if (text.length < 5 || text.length > 500) throw refuse('MISSION_GOAL_REQUIRED', 400);
      const span = Math.min(24, Math.max(0.25, Number(hours) || 4));
      const project = activeProject();
      const now = Date.now();
      const mission = { id: `mission-${now}-${crypto.randomUUID().slice(0, 8)}`, goal: text, approvedAt: new Date(now).toISOString(), expiresAt: new Date(now + span * 3600_000).toISOString() };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      const grant = currentGrant();
      fs.writeFileSync(temp, JSON.stringify({ access: 'act', project, mission, ...(mandateOf(grant) ? { mandate: grant.mandate } : {}) }) + '\n', { mode: 0o600 });
      fs.renameSync(temp, file);
      return { access: 'act', mission };
    },
    endMission() {
      const grant = currentGrant();
      if (!grant) return { access: 'off' };
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ access: readAccess(grant), project: grant.project ?? null, ...(mandateOf(grant) ? { mandate: grant.mandate } : {}) }) + '\n', { mode: 0o600 });
      fs.renameSync(temp, file);
      return { access: readAccess(grant) };
    },
    /** A file (text, up to 64 KB from an offset) or a folder (names, up to 200). */
    read({ path: rel, offset = 0 }) {
      const { project } = need('read');
      const { rel: shown, full } = safe(rel, project);
      let stat;
      try { stat = fs.statSync(full); } catch { throw refuse('NOT_FOUND', 404); }
      if (stat.isDirectory()) {
        const names = fs.readdirSync(full, { withFileTypes: true }).filter(e => !FORBIDDEN.test(e.name) && (e.isDirectory() || e.isFile())).slice(0, MAX_ENTRIES);
        return { path: shown, type: 'directory', entries: names.map(e => ({ name: e.name, type: e.isDirectory() ? 'directory' : 'file' })), truncated: names.length >= MAX_ENTRIES };
      }
      if (!stat.isFile()) throw refuse('NOT_A_FILE', 400);
      const start = Math.max(0, Math.min(Number(offset) || 0, stat.size));
      const fd = fs.openSync(full, 'r');
      try {
        const buffer = Buffer.alloc(Math.min(MAX_READ, stat.size - start));
        fs.readSync(fd, buffer, 0, buffer.length, start);
        // A binary file (video, image, archive) is described, not dumped: use jaco_exec (e.g. ffprobe) to inspect it.
        if (buffer.includes(0)) return { path: shown, type: 'binary', size: stat.size, modifiedAt: stat.mtime.toISOString(), extension: path.extname(full).toLowerCase(), content: null };
        // The hash covers the whole file, so it can be passed back as expectedHash when changing it.
        const whole = start === 0 && stat.size <= MAX_READ ? buffer : fs.readFileSync(full);
        return { path: shown, type: 'file', size: stat.size, sha256: sha(whole), offset: start, content: buffer.toString('utf8'), truncated: start + buffer.length < stat.size };
      } finally { fs.closeSync(fd); }
    },
    /** Inside the mandate: written directly, receipt linked to the mandate id. Outside: stopped, no proposal. */
    proposeWrite({ path: rel, content, expectedHash, chat, viaEdit = false }) {
      const { project, mandate } = need('act');
      const inMandate = standingNow() || (mandate && (mandate.scope.includes('write') || (viaEdit && mandate.scope.includes('edit'))));
      const mission = inMandate ? null : missionNow();
      if (!inMandate && !mission) throw refuse('MANDATE_REQUIRED', 403);
      const { rel: shown, full } = safe(rel, project);
      if (typeof content !== 'string' || !content.length || Buffer.byteLength(content) > MAX_WRITE) throw refuse('CONTENT_NOT_ALLOWED', 400);
      let current = null;
      try { if (fs.statSync(full).isFile()) current = fs.readFileSync(full, 'utf8'); else throw refuse('NOT_A_FILE', 400); } catch (e) { if (e.message === 'NOT_A_FILE') throw e; }
      if (expectedHash && sha(current ?? '') !== expectedHash) throw refuse('FILE_CHANGED', 409);
      if (!inMandate) {
        // Mission from #620: one operator approval for the folder and window; the host applies with backup + receipt.
        const action = { id: newId(), type: 'file_write', createdAt: new Date().toISOString(), status: 'approved', source: 'link-assistant',
          label: `${chat || 'An assistant'} wants to ${current === null ? 'create' : 'change'} ${shown}`, targetFilePath: shown, fullPath: full, linkProjectRoot: project,
          missionId: mission.id, missionGoal: mission.goal,
          currentCode: current ?? '', newContent: content, expectedHash: expectedHash || null,
          patchDescription: `Proposed by ${chat || 'an assistant'} through JACO Link (${current === null ? 'new file' : 'whole file'}, ${content.split('\n').length} lines).` };
        queue(action);
        onMissionAction(action);
        return { actionId: action.id, status: 'RUNNING', creates: current === null, mission: { id: mission.id, goal: mission.goal, expiresAt: mission.expiresAt } };
      }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      // The scratch file must be newly created, never an existing hardlink or
      // symlink that bypasses the selected destination's path checks.
      const temp = path.join(path.dirname(full), '.jaco-write-'+crypto.randomUUID()+'.tmp');
      let ownsTemp = false;
      try {
        const fd = fs.openSync(temp, 'wx', 0o600);
        ownsTemp = true;
        try { fs.writeFileSync(fd, content); }
        finally { fs.closeSync(fd); }
        fs.renameSync(temp, full);
        ownsTemp = false;
      } finally {
        if (ownsTemp) { try { fs.unlinkSync(temp); } catch { /* do not hide the original write failure */ } }
      }
      const readBack = fs.readFileSync(full);
      const afterHash = sha(readBack);
      if (afterHash !== sha(content) || readBack.length !== Buffer.byteLength(content)) throw refuse('LINK_WRITE_READBACK_UNVERIFIED', 500);
      const action = { id: newId(), type: 'file_write', createdAt: new Date().toISOString(), status: 'executed', source: 'link-assistant',
        label: `${chat || 'An assistant'} ${current === null ? 'created' : 'changed'} ${shown} under local access`, targetFilePath: shown, fullPath: full, linkProjectRoot: project,
        mandateId: (mandate?.id || null), currentCode: current ?? '', newContent: content, expectedHash: expectedHash || null,
        result: { success: true, beforeHash: current === null ? null : sha(current), afterHash, bytes: readBack.length, independentlyReadBack: true, mandateId: (mandate?.id || null) } };
      queue(action);
      return { actionId: action.id, status: 'DONE', verified: true, mandateId: (mandate?.id || null), sha256: afterHash, bytes: readBack.length, creates: current === null };
    },
    /** Plain-text search (case-insensitive) in text files of the workspace: file, line and the line itself. */
    search({ query, path: rel = '.' }) {
      const { project } = need('read');
      const needle = String(query ?? '').toLowerCase();
      if (needle.length < 2 || needle.length > 200) throw refuse('QUERY_NOT_ALLOWED', 400);
      const { full } = safe(rel, project);
      const matches = []; let scanned = 0;
      const walk = dir => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (matches.length >= MAX_MATCHES || scanned >= MAX_FILES) return;
          if (FORBIDDEN.test(e.name)) continue;
          const child = path.join(dir, e.name);
          try { safe(path.relative(project, child), project); } catch { continue; }
          if (e.isDirectory()) { walk(child); continue; }
          if (!e.isFile()) continue;
          let stat; try { stat = fs.statSync(child); } catch { continue; }
          if (stat.size > 256 * 1024) continue;
          scanned++;
          let body; try { body = fs.readFileSync(child); } catch { continue; }
          if (body.includes(0)) continue;
          const lines = body.toString('utf8').split('\n');
          for (let i = 0; i < lines.length && matches.length < MAX_MATCHES; i++) {
            if (lines[i].toLowerCase().includes(needle)) matches.push({ path: path.relative(project, child).split(path.sep).join('/'), line: i + 1, text: lines[i].slice(0, 240) });
          }
        }
      };
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else { const l = fs.readFileSync(full, 'utf8').split('\n'); l.forEach((t, i) => { if (matches.length < MAX_MATCHES && t.toLowerCase().includes(needle)) matches.push({ path: safe(rel, project).rel, line: i + 1, text: t.slice(0, 240) }); }); }
      return { query: String(query), matches, truncated: matches.length >= MAX_MATCHES || scanned >= MAX_FILES, filesScanned: scanned };
    },
    /** One exact replacement in an existing file, queued like a write. The text to replace must occur exactly once. */
    proposeEdit({ path: rel, oldText, newText, chat }) {
      const { project, mandate } = need('act');
      if (!standingNow() && !(mandate && (mandate.scope.includes('edit') || mandate.scope.includes('write'))) && !missionNow()) throw refuse('MANDATE_REQUIRED', 403);
      const { rel: shown, full } = safe(rel, project);
      let current;
      try { current = fs.readFileSync(full, 'utf8'); } catch { throw refuse('NOT_FOUND', 404); }
      if (typeof oldText !== 'string' || !oldText.length || typeof newText !== 'string') throw refuse('EDIT_NOT_ALLOWED', 400);
      const first = current.indexOf(oldText);
      if (first < 0) throw refuse('EDIT_TEXT_NOT_FOUND', 409);
      if (current.indexOf(oldText, first + 1) >= 0) throw refuse('EDIT_TEXT_NOT_UNIQUE', 409);
      const next = current.slice(0, first) + newText + current.slice(first + oldText.length);
      return this.proposeWrite({ path: shown, content: next, expectedHash: sha(current), chat, viaEdit: true });
    },
    /** Processes with RAM per process, largest first. Reading needs the same open tools as file reads.
     * @param {{limit?:number}} [input] */
    async processes({ limit } = {}) {
      need('read');
      return processTools.list({ limit });
    },
    /** Stop one process, only inside a mandate whose scope includes "processes". Outside: stop, nothing killed.
     *  Protected system/JACO processes are refused by processTools whatever the mandate says. Receipt is queued.
     * @param {{pid?:number, expectedName?:string, expectedBirth?:string, requireIdentity?:boolean, chat?:string}} [input] */
    async killProcess({ pid, expectedName = '', expectedBirth, requireIdentity=false, chat } = {}) {
      const admitted = need('act'), {mandate}=admitted;
      const permitted = entry => standingNow() || entry.mandate?.scope.includes('processes');
      if(!permitted(admitted))throw refuse('MANDATE_REQUIRED',403);
      const authorize=()=>{
        let current;try{current=need('act');}catch{throw refuse('PROCESS_ACCESS_CHANGED',403);}
        if(!permitted(current)||(current.mandate?.id||null)!==(mandate?.id||null)||path.relative(admitted.project,current.project))throw refuse('PROCESS_ACCESS_CHANGED',403);
      };
      const id=newId(),createdAt=new Date().toISOString();
      // Persist admission before observing or signalling the process. A lost
      // reply after dispatch leaves an auditable RUNNING receipt, not a retry.
      if(requireIdentity)recordReceipt({id,createdAt,type:'process_kill',status:'approved',source:'link-assistant',
        label:'Process stop admitted; outcome not verified',mandateId:mandate?.id||null,
        result:{success:false,verified:false,pid:Number(pid),name:expectedName,birthId:expectedBirth}});
      let receipt;
      try { receipt = await processTools.kill({ pid, expectedName, expectedBirth, requireIdentity, authorize }); }
      catch (e) {
        const action = { id, type: 'process_kill', createdAt, status: 'failed', source: 'link-assistant',
          label: `${chat || 'An assistant'} could not stop process ${Number(pid) || '?'} (${e.message}) under local access`, mandateId: (mandate?.id || null),
          result: { success: false, error: e.message, pid: e.pid ?? Number(pid) ?? null, name: e.name || null, ramMbBefore: e.ramMbBefore ?? null, mandateId: (mandate?.id || null) } };
        queue(action);
        throw Object.assign(refuse(e.message, e.status || 409), { actionId: action.id, pid: action.result.pid, name: action.result.name, ramMbBefore: action.result.ramMbBefore });
      }
      const done = receipt.result === 'terminated' && receipt.verified === true;
      const action = { id, type: 'process_kill', createdAt, status: done ? 'executed' : 'failed', source: 'link-assistant',
        label: `${chat || 'An assistant'} ${done ? 'stopped' : 'tried to stop'} ${receipt.name} (pid ${receipt.pid}, ${receipt.ramMbBefore} MB) under local access`, mandateId: (mandate?.id || null),
        result: { success: done, ...receipt, mandateId: (mandate?.id || null) } };
      queue(action);
      return { actionId: action.id, status: done ? 'DONE' : 'FAILED', verified: done, mandateId: (mandate?.id || null),
        pid: receipt.pid, name: receipt.name, birthId:receipt.birthId, ramMbBefore: receipt.ramMbBefore, result: receipt.result, error: receipt.error };
    },
    /** Activate local JACO (port 3000): inside a mandate with scope "activate", verify the runtime
     *  heartbeat and receipt AKTIVERAD with time and version. The host answering at all proves the
     *  runtime is up; cold-starting a stopped runtime needs the always-on guardian to join Link,
     *  which it does not yet — that stays an exact blocker, never a silent success. */
    async activate({ chat } = {}) {
      const { mandate } = need('act');

      if (!standingNow() && !(mandate && mandate.scope.includes('activate'))) throw refuse('MANDATE_REQUIRED', 403);
      const info = runtimeInfo() || {};
      const at = new Date().toISOString();
      const receipt = { state: 'AKTIVERAD', at, port: 3000, version: String(info.version || ''), heartbeat: 'verified', mandateId: (mandate?.id || null) };
      const action = { id: newId(), type: 'activate', createdAt: at, status: 'executed', source: 'link-assistant',
        label: `${chat || 'An assistant'} activated local JACO under local access`, mandateId: (mandate?.id || null),
        result: { success: true, ...receipt } };
      queue(action);
      return { actionId: action.id, status: 'DONE', verified: true, receipt };
    },
    /** One named command inside a mandate with scope "command". Unknown names run nothing. */
    async command({ name, chat } = {}) {
      const { project, mandate } = need('act');

      if (!standingNow() && !(mandate && mandate.scope.includes('command'))) throw refuse('MANDATE_REQUIRED', 403);
      const spec = NAMED_COMMANDS[String(name || '')];
      if (!spec) throw refuse('COMMAND_NOT_ALLOWED', 400);
      const run = runNamed || ((file, args, cwd) => new Promise(resolve => {
        execFile(file, args, { cwd, timeout: 30_000, maxBuffer: 256 * 1024, shell: false, windowsHide: true },
          (error, stdout, stderr) => resolve({ exitCode: error ? (Number(error.code) || 1) : 0,
            output: String(stdout || '') + String(stderr || '') }));
      }));
      const { exitCode, output } = await run(spec[0], spec[1], project);
      const text = String(output || '').slice(-MAX_OUTPUT);
      const done = exitCode === 0;
      const action = { id: newId(), type: 'named_command', createdAt: new Date().toISOString(), status: done ? 'executed' : 'failed', source: 'link-assistant',
        label: `${chat || 'An assistant'} ran ${name} under local access`, mandateId: (mandate?.id || null), command: String(name),
        result: { success: done, exitCode, output: text, truncated: String(output || '').length > MAX_OUTPUT, mandateId: (mandate?.id || null) } };
      queue(action);
      return { actionId: action.id, status: done ? 'DONE' : 'FAILED', verified: done, mandateId: (mandate?.id || null),
        name: String(name), exitCode, output: text, truncated: action.result.truncated };
    },
    /** Free-text shell, Python or Node. Standing access or a mandate with scope "shell"; project folder as cwd. */
    async exec({ language, code, timeoutSeconds, chat, via } = {}, { onOutput, onProcess } = {}) {
      const { project, mandate } = need('act');
      // via "terminal": the signed-in operator typing in JACO Remote. Chats never send it (the cloud gateway builds the body itself).
      const operator = via === 'terminal';
      if (!operator && !standingNow() && !(mandate && mandate.scope.includes('shell'))) throw refuse('MANDATE_REQUIRED', 403);
      const lang = String(language || '');
      if (!EXEC_LANGUAGES.includes(lang)) throw refuse('LANGUAGE_NOT_SUPPORTED', 400);
      if (typeof code !== 'string' || !code.trim()) throw refuse('CODE_REQUIRED', 400);
      if (code.length > MAX_CODE || code.includes('\0')) throw refuse('CODE_TOO_LARGE', 413);
      if (touchesAccessSettings(code)) throw refuse('ACCESS_SETTINGS_PROTECTED', 403);
      if (!operator && movesMoney(code)) throw refuse('PAYMENT_NEEDS_OPERATOR', 403);
      const who = operator ? 'The operator' : (chat || 'An assistant');
      const seconds = Math.min(EXEC_MAX_SECONDS, Math.max(1, Math.floor(Number(timeoutSeconds)) || EXEC_DEFAULT_SECONDS));
      const preview = code.replace(/\s+/g, ' ').trim().slice(0, 160);
      const [file, args] = execCommandLine(lang, code);
      const run = runExec || runProgram;
      const { exitCode, output, truncated, timedOut, missing } = await run(file, args, { cwd: project, env: process.env, timeoutMs: seconds * 1000, maxOutput: MAX_OUTPUT, onOutput, onProcess });
      const text = String(output || '').slice(-MAX_OUTPUT);
      const done = exitCode === 0;
      const action = { id: newId(), type: 'shell_exec', createdAt: new Date().toISOString(), status: done ? 'executed' : 'failed', source: 'link-assistant',
        label: `${who} ran ${lang} code ${operator ? 'in the JACO Remote terminal' : 'under local access'}`, mandateId: (mandate?.id || null), command: preview, language: lang,
        result: { success: done, exitCode, output: text, truncated: truncated === true || String(output || '').length > MAX_OUTPUT, timedOut: timedOut === true, mandateId: (mandate?.id || null) } };
      queue(action);
      return { actionId: action.id, status: done ? 'DONE' : 'FAILED', verified: done, mandateId: (mandate?.id || null), language: lang,
        exitCode, output: text, truncated: action.result.truncated, timedOut: timedOut === true, ...(missing ? { error: lang === 'python' ? 'PYTHON_NOT_FOUND' : lang === 'node' ? 'NODE_NOT_FOUND' : 'SHELL_NOT_FOUND' } : {}) };
    },
    /** JACO Witness + HandsOff + Nova as one eyes-and-hands status. Reading needs open tools;
     *  acting on screen stays behind scope "screen" and the existing verified executors. */
    async eyesHands() {
      need('read');
      if (!eyesHandsStatus) return { state: 'UNAVAILABLE', error: 'EYES_HANDS_NOT_WIRED',
        message: 'JACO Witness/HandsOff/Nova status is not wired into this runtime build.' };
      const status = await eyesHandsStatus();
      // OK only over live data: a stale or corrupt JACO Witness stream names itself.
      const witness = status?.witness;
      if (witness && ['STALE', 'CORRUPT', 'MISSING'].includes(witness.state)) {
        return { ...status, state: witness.state, error: witness.error || `WITNESS_STREAM_${witness.state}`,
          message: `JACO Witness stream is ${witness.state.toLowerCase()}${witness.at ? ` since ${witness.at}` : ''}; perception must restart to regenerate it.` };
      }
      if (witness && witness.state !== 'OK') {
        return { ...status, state: 'UNAVAILABLE', error: witness.error || 'WITNESS_STREAM_UNKNOWN',
          message: 'JACO Witness stream state was not verified; refusing to report OK over unchecked data.' };
      }
      return { state: 'OK', ...status };
    },
    /** What is on screen: numbered elements, and an image when the operator allows it. Standing access or scope "screen".
     * @param {{ holder?: string, hwnd?: number, image?: boolean, proof?: boolean }} [options]
     */
    async screenSee({ holder, hwnd, image, proof = false } = {}) {
      const { authorize } = screenAccess('read');
      if (!screen) throw refuse('SCREEN_NOT_AVAILABLE', 503);
      const result = await screen.see({ holder, hwnd, image, authorize, proof: proof === true });
      authorize();
      return result;
    },
    /** Internal candidate read and admission-bound verifier. The closure never leaves the server. */
    async activeViewCandidates({image=false,task=false} = {}){
      if(typeof task!=='boolean')throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);
      const { authorize }=screenAccess(task?'act':'read');
      if(!screen||typeof screen.bindActiveViewAdmission!=='function'||typeof screen.activeViewCandidates!=='function'||typeof screen.verifyActiveViewCandidate!=='function')throw refuse('SCREEN_NOT_AVAILABLE',503);
      const admission=screen.bindActiveViewAdmission({authorize,image});
      const candidates=await screen.activeViewCandidates({authorize:admission,image});
      admission();
      return {candidates,authorize:admission,verify:async selectedWindow=>{
        admission();
        const result=await screen.verifyActiveViewCandidate({selectedWindow,authorize:admission,image});
        admission();
        return result;
      }};
    },
    /** Internal agent-flow seam: a task grant for one runtime-observed window, admitted by the
     *  operator's signed standing mandate instead of a per-window owner selection. The candidate
     *  window is re-observed and identity-checked through the same admission-bound verifier the
     *  owner flow uses before anything is minted; no route exposes this. */
    async screenMandateTask({ holder, device, selectedWindow, image = false, actions, actionLimit, allowNavigation = false } = {}) {
      const { authorize } = screenAccess('act');
      if (!screenMandateAdmission || typeof screenMandateAdmission.approveTask !== 'function' ||
          !screen || typeof screen.bindActiveViewAdmission !== 'function' || typeof screen.verifyActiveViewCandidate !== 'function')
        throw refuse('SCREEN_NOT_AVAILABLE', 503);
      const admission = screen.bindActiveViewAdmission({ authorize, image });
      const fresh = await screen.verifyActiveViewCandidate({ selectedWindow, authorize: admission, image });
      admission();
      const grantId = screenMandateAdmission.approveTask({ holder, device, selectedWindow: fresh, image, actions, actionLimit, allowNavigation });
      return { grantId };
    },
    /** Internal scoped reader seam; no route exposes it until trusted local issuance is wired. */
    async screenSeeActiveView({ holder, device, grantId, image = false } = {}) {
      const { authorize } = screenAccess('read');
      if (!screen || typeof screen.seeActiveView !== 'function') throw refuse('SCREEN_NOT_AVAILABLE', 503);
      const result = await screen.seeActiveView({ holder, device, grantId, image, authorize });
      authorize();
      return result;
    },
    /** One action on one numbered element, in turn with other assistants. The receipt never holds the typed text. */
    /** Internal selected task only.
     * @param {{holder?:string,device?:string,grantId?:string,viewId?:string,element?:number,action?:string,text?:string,image?:boolean,done?:boolean,chat?:string}} [options]
     */
    async screenActActiveView({holder,device,grantId,viewId,element,action,text,image=false,done=false,chat}={}){
      // Only a future trusted owner-selected action adapter calls this; no ordinary runtime route accepts the scope ID.
      return this.screenAct({holder,viewId,element,action,text,image,done,chat,activeTask:{id:grantId,holder,device,image}});
    },
    /** @param {{holder?:string,viewId?:string,element?:number,action?:string,text?:string,image?:boolean,done?:boolean,release?:boolean,chat?:string,activeTask?:any}} [options] */
    async screenAct({ holder, viewId, element, action: kind, text: typed, image, done, release, chat, activeTask=null } = {}) {
      const { mandate, authorize } = screenAccess('act');
      if (!screen) throw refuse('SCREEN_NOT_AVAILABLE', 503);
      if (release === true) {if(activeTask)throw refuse('SCREEN_ACTIVE_VIEW_NOT_GRANTED',403);return { status: 'RELEASED', ...screen.release({ holder }) };}
      let result;
      try { result = await screen.act({ holder, label: chat || 'An assistant', viewId, element, action: kind, text: typed, image, done, authorize,activeTask }); }
      catch (error) {
        if (error.message === 'SCREEN_TAKEN') return { status: 'WAITING_FOR_TURN', turn: error.turn };
        if (error.message === 'SCREEN_CONTROL_NOT_GRANTED' && error.request) return { status: 'NEEDS_APPROVAL', request: error.request };
        throw error;
      }
      // The action may already have run: retain its receipt, but never deliver a view after revocation.
      try { authorize(); } catch { result = { outcome: result.outcome, action: result.action, element: result.element, receiptId: result.receiptId, view: { unavailable: 'SCREEN_WORKSPACE_ACCESS_CHANGED' } }; }
      const changed = result.outcome === 'CHANGED', at = new Date().toISOString();
      const action = { id: newId(), type: 'screen_action', createdAt: at, status: result.outcome === 'UNKNOWN' ? 'unknown' : 'executed', source: 'link-assistant',
        label: `${chat || 'An assistant'} used ${kind} on screen`, mandateId: (mandate?.id || null), command: String(kind),
        result: { success: result.outcome !== 'UNKNOWN', verified: changed, state: result.outcome, at } };
      queue(action);
      return { actionId: action.id, status: result.outcome === 'UNKNOWN' ? 'UNKNOWN' : 'DONE', verified: changed, mandateId: (mandate?.id || null), screen: result };
    },
    status(id) {
      const action = (find ? find(String(id ?? '')) : null) || receiptStore.get(id);
      if (!action || action.source !== 'link-assistant') throw refuse('NOT_FOUND', 404);
      const state = { pending: 'PENDING_APPROVAL', approved: 'RUNNING', rejected: 'REJECTED', executed: 'DONE', failed: 'FAILED' }[action.status] || 'UNKNOWN';
      const result = action.result && typeof action.result === 'object' ? action.result : null;
      if (action.type === 'process_kill') {
        const verified = state === 'DONE' && result?.success === true && result.verified === true;
        return { status: state === 'DONE' && !verified ? 'UNKNOWN' : state, verified, mandateId: action.mandateId || result?.mandateId || undefined,
          type: 'process_kill', pid: result?.pid ?? undefined, name: result?.name ?? undefined, birthId:result?.birthId??undefined,
          ramMbBefore: result?.ramMbBefore ?? undefined, result: result?.result ?? undefined, error: result?.error ?? undefined };
      }
      const verified = state === 'DONE' && action.type === 'file_write' && result?.success === true && result.independentlyReadBack === true && /^[a-f0-9]{64}$/.test(result.afterHash || '') && Number.isInteger(result.bytes) && result.bytes >= 0 && result.bytes <= MAX_WRITE;
      return { status: state === 'DONE' && action.type === 'file_write' && !verified ? 'UNKNOWN' : state, verified, mandateId: action.mandateId || result?.mandateId || undefined, missionId: action.missionId || undefined, ...(verified ? { bytes: result.bytes } : {}), type: action.type === 'file_write' ? 'write' : 'run', path: action.targetFilePath || undefined, command: action.command || undefined,
        ...(result ? { exitCode: result.exitCode ?? undefined, output: typeof result.output === 'string' ? result.output.slice(-MAX_OUTPUT) : undefined, truncated: result.truncated === true || undefined, beforeHash: result.beforeHash, afterHash: verified ? result.afterHash : undefined } : {}) };
    },
  };
}
