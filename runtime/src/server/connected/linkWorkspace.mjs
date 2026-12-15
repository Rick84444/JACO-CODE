// The computer's own tools for assistants on the operator's JACO account (ChatGPT, Claude, Gemini, ...): read a file or
// folder in the workspace or propose a file change. Nothing here needs another MCP server.
//
// Rules that hold whatever an assistant asks:
//  - The operator chooses, on this computer only, what is open: off (default), read, or act (read plus file-change proposals).
//  - Everything stays inside the workspace root; secrets, .git and .jaco are never readable or writable.
//  - A file change waits for approval. Terminal commands cannot be submitted by a Link assistant.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { REMOTE_COMMAND_RETIRED } from '../../../../site/jacocode.com/link-protocol.mjs';

export const WORKSPACE_ACCESS = ['off', 'read', 'act'];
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
const inside = (base, target) => {
  const relative = path.relative(base, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};
/**
 * @param {{file:string, root:()=>string|null, protectedRoots?:Array<string|undefined>, queue:(action:any)=>void, find:(id:string)=>any, onMissionAction?:(action:any)=>void}} options
 */
export function createLinkWorkspace({ file, root, protectedRoots = [], queue, find, onMissionAction = () => {} }) {
  const currentGrant = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { return null; }
  };
  const activeProject = () => {
    const selected = root();
    if (!selected) throw refuse('WORKSPACE_PROJECT_NOT_SELECTED', 403);
    let canonical;
    try {
      canonical = fs.realpathSync(selected);
      if (path.relative(selected, canonical) || !fs.lstatSync(selected).isDirectory()) throw Error();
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
  const readAccess = grant => WORKSPACE_ACCESS.includes(grant?.access) ? grant.access : 'off';
  const need = level => {
    const project = activeProject(), grant = currentGrant(), have = readAccess(grant);
    if (have === 'off' || typeof grant?.project !== 'string' || !path.isAbsolute(grant.project)) throw refuse('WORKSPACE_TOOLS_OFF', 403);
    if (path.relative(project, grant.project)) throw refuse('WORKSPACE_PROJECT_CHANGED', 403);
    if (level === 'act' && have !== 'act') throw refuse('WORKSPACE_TOOLS_READ_ONLY', 403);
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
    try { need('read'); return readAccess(currentGrant()); }
    catch { return 'off'; }
  };
  const safe = rel => {
    const project = activeProject();
    const value = String(rel ?? '').replace(/\\/g, '/').replace(/^\.\//, '') || '.';
    if (FORBIDDEN.test(value) || path.isAbsolute(value) || /[:\0]/.test(value)) throw refuse('PATH_NOT_ALLOWED', 403);
    const full = path.resolve(project, value);
    if (!inside(project, full)) throw refuse('PATH_NOT_ALLOWED', 403);
    let cursor = project;
    for (const part of path.relative(project, full).split(path.sep).filter(Boolean)) {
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
    return { rel: value, full, project };
  };
  const newId = () => `action-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  return {
    access,
    approvalPath(action) {
      need('act');
      const { full, project } = safe(action?.targetFilePath);
      if (action?.linkProjectRoot !== project || action?.fullPath !== full) throw refuse('WORKSPACE_PROJECT_CHANGED', 409);
      return full;
    },
    setAccess(value) {
      if (!WORKSPACE_ACCESS.includes(value)) throw refuse('INVALID_ACCESS', 400);
      const project = value === 'off' ? null : activeProject();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ access: value, project }) + '\n', { mode: 0o600 });
      fs.renameSync(temp, file);
      return { access: value };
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
      fs.writeFileSync(temp, JSON.stringify({ access: 'act', project, mission }) + '\n', { mode: 0o600 });
      fs.renameSync(temp, file);
      return { access: 'act', mission };
    },
    endMission() {
      const grant = currentGrant();
      if (!grant) return { access: 'off' };
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ access: readAccess(grant), project: grant.project ?? null }) + '\n', { mode: 0o600 });
      fs.renameSync(temp, file);
      return { access: readAccess(grant) };
    },
    /** A file (text, up to 64 KB from an offset) or a folder (names, up to 200). */
    read({ path: rel, offset = 0 }) {
      need('read');
      const { rel: shown, full } = safe(rel);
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
        if (buffer.includes(0)) throw refuse('BINARY_FILE', 415);
        // The hash covers the whole file, so it can be passed back as expectedHash when changing it.
        const whole = start === 0 && stat.size <= MAX_READ ? buffer : fs.readFileSync(full);
        return { path: shown, type: 'file', size: stat.size, sha256: sha(whole), offset: start, content: buffer.toString('utf8'), truncated: start + buffer.length < stat.size };
      } finally { fs.closeSync(fd); }
    },
    /** Queues a whole-file write. Nothing is written until the operator approves it. */
    proposeWrite({ path: rel, content, expectedHash, chat }) {
      need('act');
      const { rel: shown, full, project } = safe(rel);
      if (typeof content !== 'string' || !content.length || Buffer.byteLength(content) > MAX_WRITE) throw refuse('CONTENT_NOT_ALLOWED', 400);
      let current = null;
      try { if (fs.statSync(full).isFile()) current = fs.readFileSync(full, 'utf8'); else throw refuse('NOT_A_FILE', 400); } catch (e) { if (e.message === 'NOT_A_FILE') throw e; }
      if (expectedHash && sha(current ?? '') !== expectedHash) throw refuse('FILE_CHANGED', 409);
      const action = { id: newId(), type: 'file_write', createdAt: new Date().toISOString(), status: 'pending', source: 'link-assistant',
        label: `${chat || 'An assistant'} wants to ${current === null ? 'create' : 'change'} ${shown}`, targetFilePath: shown, fullPath: full, linkProjectRoot: project,
        currentCode: current ?? '', newContent: content, expectedHash: expectedHash || null,
        patchDescription: `Proposed by ${chat || 'an assistant'} through JACO Link (${current === null ? 'new file' : 'whole file'}, ${content.split('\n').length} lines).` };
      const mission = missionNow();
      if (mission) { action.status = 'approved'; action.missionId = mission.id; action.missionGoal = mission.goal; }
      queue(action);
      if (mission) { onMissionAction(action); return { actionId: action.id, status: 'RUNNING', creates: current === null, mission: { id: mission.id, goal: mission.goal, expiresAt: mission.expiresAt } }; }
      return { actionId: action.id, status: 'PENDING_APPROVAL', creates: current === null };
    },
    /** Plain-text search (case-insensitive) in text files of the workspace: file, line and the line itself. */
    search({ query, path: rel = '.' }) {
      need('read');
      const needle = String(query ?? '').toLowerCase();
      if (needle.length < 2 || needle.length > 200) throw refuse('QUERY_NOT_ALLOWED', 400);
      const { full } = safe(rel);
      const matches = []; let scanned = 0;
      const walk = dir => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (matches.length >= MAX_MATCHES || scanned >= MAX_FILES) return;
          if (FORBIDDEN.test(e.name)) continue;
          const child = path.join(dir, e.name);
          try { safe(path.relative(activeProject(), child)); } catch { continue; }
          if (e.isDirectory()) { walk(child); continue; }
          if (!e.isFile()) continue;
          let stat; try { stat = fs.statSync(child); } catch { continue; }
          if (stat.size > 256 * 1024) continue;
          scanned++;
          let body; try { body = fs.readFileSync(child); } catch { continue; }
          if (body.includes(0)) continue;
          const lines = body.toString('utf8').split('\n');
          for (let i = 0; i < lines.length && matches.length < MAX_MATCHES; i++) {
            if (lines[i].toLowerCase().includes(needle)) matches.push({ path: path.relative(root(), child).split(path.sep).join('/'), line: i + 1, text: lines[i].slice(0, 240) });
          }
        }
      };
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else { const l = fs.readFileSync(full, 'utf8').split('\n'); l.forEach((t, i) => { if (matches.length < MAX_MATCHES && t.toLowerCase().includes(needle)) matches.push({ path: safe(rel).rel, line: i + 1, text: t.slice(0, 240) }); }); }
      return { query: String(query), matches, truncated: matches.length >= MAX_MATCHES || scanned >= MAX_FILES, filesScanned: scanned };
    },
    /** One exact replacement in an existing file, queued like a write. The text to replace must occur exactly once. */
    proposeEdit({ path: rel, oldText, newText, chat }) {
      need('act');
      const { rel: shown, full } = safe(rel);
      let current;
      try { current = fs.readFileSync(full, 'utf8'); } catch { throw refuse('NOT_FOUND', 404); }
      if (typeof oldText !== 'string' || !oldText.length || typeof newText !== 'string') throw refuse('EDIT_NOT_ALLOWED', 400);
      const first = current.indexOf(oldText);
      if (first < 0) throw refuse('EDIT_TEXT_NOT_FOUND', 409);
      if (current.indexOf(oldText, first + 1) >= 0) throw refuse('EDIT_TEXT_NOT_UNIQUE', 409);
      const next = current.slice(0, first) + newText + current.slice(first + oldText.length);
      return this.proposeWrite({ path: shown, content: next, expectedHash: sha(current), chat });
    },
    status(id) {
      const action = find(String(id ?? ''));
      if (!action || action.source !== 'link-assistant') throw refuse('NOT_FOUND', 404);
      const state = { pending: 'PENDING_APPROVAL', approved: 'RUNNING', rejected: 'REJECTED', executed: 'DONE', failed: 'FAILED' }[action.status] || 'UNKNOWN';
      const result = action.result && typeof action.result === 'object' ? action.result : null;
      const verified = state === 'DONE' && action.type === 'file_write' && result?.success === true && result.independentlyReadBack === true && /^[a-f0-9]{64}$/.test(result.afterHash || '') && Number.isInteger(result.bytes) && result.bytes >= 0 && result.bytes <= MAX_WRITE;
      return { status: state === 'DONE' && action.type === 'file_write' && !verified ? 'UNKNOWN' : state, verified, ...(verified ? { bytes: result.bytes } : {}), type: action.type === 'file_write' ? 'write' : 'run', path: action.targetFilePath || undefined, command: action.command || undefined,
        ...(result ? { exitCode: result.exitCode ?? undefined, output: typeof result.output === 'string' ? result.output.slice(-MAX_OUTPUT) : undefined, truncated: result.truncated === true || undefined, beforeHash: result.beforeHash, afterHash: verified ? result.afterHash : undefined } : {}) };
    },
  };
}
