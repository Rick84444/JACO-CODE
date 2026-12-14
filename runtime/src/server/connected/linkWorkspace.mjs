// The computer's own tools for assistants on the operator's JACO account (ChatGPT, Claude, Gemini, ...): read a file or
// folder in the workspace, propose a file change, propose a command. Nothing here needs another MCP server.
//
// Rules that hold whatever an assistant asks:
//  - The operator chooses, on this computer only, what is open: off (default), read, or act (read plus proposals).
//  - Everything stays inside the workspace root; secrets, .git and .jaco are never readable or writable.
//  - A change or a command never runs on the assistant's word. It becomes a pending action in the Approval Center
//    and runs only after the operator approves it there. Only a short list of read-only commands runs at once.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const WORKSPACE_ACCESS = ['off', 'read', 'act'];
const MAX_READ = 64 * 1024, MAX_WRITE = 40 * 1024, MAX_ENTRIES = 200, MAX_OUTPUT = 12_000, MAX_MATCHES = 60, MAX_FILES = 3000;
// Same family of paths the Aura chat tools refuse, plus the operator's own state.
const FORBIDDEN = /(^|[\\/])(\.git|\.jaco|\.ssh|node_modules)([\\/]|$)|(^|[\\/])\.env|secret|credential|\.pem$|\.key$|(^|[\\/])id_(rsa|ed25519|ecdsa)/i;
const refuse = (code, status = 409) => Object.assign(new Error(code), { status });
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
// Commands that cannot change anything run without asking. Each argument is a plain word: no flag that writes,
// loads a helper program or points git somewhere else.
const READ_ONLY_GIT = new Set(['status', 'log', 'diff', 'show']);
const PLAIN_ARG = /^[\w./:@~^=,%+-]{1,200}$/;
const RISKY_FLAG = /^(--output|--ext-diff|--textconv|--exec|--git-dir|--work-tree|--config|-c$|-C$|-O)/;
// An automatic command may only name paths inside the workspace that the file tools would also allow. Any operand with
// a drive, a leading slash, "..", a blocked name (also after "rev:") or git's --no-index is left for the operator.
const BLOCKED_OPERAND = /(^|[\\/:])(\.git|\.jaco|\.ssh|node_modules)([\\/]|$)|(^|[\\/:])\.env|secret|credential|\.pem|\.key|id_(rsa|ed25519|ecdsa)/i;
const operandAllowed = a => a === '--no-index' ? false : a.startsWith('-') ? true : !(path.isAbsolute(a) || /^[A-Za-z]:/.test(a) || a.split(/[\\/]/).includes('..') || BLOCKED_OPERAND.test(a));
const SHELL_OPERATORS = /[;&|`$><\r\n\0]/;

/** Splits a command line into words without a shell: quotes group words, nothing is expanded. */
export function splitCommand(line) {
  const text = String(line ?? '').trim();
  if (!text || text.length > 2000 || SHELL_OPERATORS.test(text)) throw refuse('COMMAND_NOT_ALLOWED', 400);
  const words = []; let current = '', quote = null, started = false;
  for (const ch of text) {
    if (quote) { if (ch === quote) quote = null; else current += ch; }
    else if (ch === '"' || ch === "'") { quote = ch; started = true; }
    else if (/\s/.test(ch)) { if (started || current) words.push(current); current = ''; started = false; }
    else current += ch;
  }
  if (quote) throw refuse('COMMAND_NOT_ALLOWED', 400);
  if (started || current) words.push(current);
  if (!words.length || words.length > 40) throw refuse('COMMAND_NOT_ALLOWED', 400);
  return words;
}
/** True only for a command that reads and cannot be made to write. */
export function isReadOnlyCommand(words) {
  const [exe, ...args] = words;
  if (!args.every(a => PLAIN_ARG.test(a) && !RISKY_FLAG.test(a) && operandAllowed(a))) return false;
  if (exe === 'pwd') return args.length === 0;
  if (exe === 'ls') return true;
  return exe === 'git' && READ_ONLY_GIT.has(args[0]);
}

/**
 * @param {{file:string, root:()=>string, resolve:(rel:string)=>string, queue:(action:any)=>void, find:(id:string)=>any,
 *   readOnlyRun:(action:any)=>Promise<void>}} options
 */
export function createLinkWorkspace({ file, root, resolve, queue, find, readOnlyRun }) {
  const access = () => {
    try { const value = JSON.parse(fs.readFileSync(file, 'utf8'))?.access; return WORKSPACE_ACCESS.includes(value) ? value : 'off'; }
    catch { return 'off'; } // unreadable means closed
  };
  const need = level => {
    const have = access();
    if (have === 'off' || (level === 'act' && have !== 'act')) throw refuse(have === 'off' ? 'WORKSPACE_TOOLS_OFF' : 'WORKSPACE_TOOLS_READ_ONLY', 403);
  };
  const safe = rel => {
    const value = String(rel ?? '').replace(/\\/g, '/').replace(/^\.\//, '') || '.';
    if (FORBIDDEN.test(value)) throw refuse('PATH_NOT_ALLOWED', 403);
    let full;
    try { full = value === '.' ? root() : resolve(value); } catch { throw refuse('PATH_NOT_ALLOWED', 403); }
    // A link inside the workspace must not lead to a blocked file either.
    try {
      const target = path.relative(fs.realpathSync(root()), fs.realpathSync(full));
      if (FORBIDDEN.test(target)) throw refuse('PATH_NOT_ALLOWED', 403);
    } catch (e) { if (e.message === 'PATH_NOT_ALLOWED') throw e; /* a file that does not exist yet has no target */ }
    return { rel: value, full };
  };
  const newId = () => `action-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  return {
    access,
    setAccess(value) {
      if (!WORKSPACE_ACCESS.includes(value)) throw refuse('INVALID_ACCESS', 400);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ access: value }) + '\n', { mode: 0o600 });
      fs.renameSync(temp, file);
      return { access: value };
    },
    /** A file (text, up to 64 KB from an offset) or a folder (names, up to 200). */
    read({ path: rel, offset = 0 }) {
      need('read');
      const { rel: shown, full } = safe(rel);
      let stat;
      try { stat = fs.statSync(full); } catch { throw refuse('NOT_FOUND', 404); }
      if (stat.isDirectory()) {
        const names = fs.readdirSync(full, { withFileTypes: true }).filter(e => !FORBIDDEN.test(e.name)).slice(0, MAX_ENTRIES);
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
      const { rel: shown, full } = safe(rel);
      if (typeof content !== 'string' || !content.length || Buffer.byteLength(content) > MAX_WRITE) throw refuse('CONTENT_NOT_ALLOWED', 400);
      let current = null;
      try { if (fs.statSync(full).isFile()) current = fs.readFileSync(full, 'utf8'); else throw refuse('NOT_A_FILE', 400); } catch (e) { if (e.message === 'NOT_A_FILE') throw e; }
      if (expectedHash && sha(current ?? '') !== expectedHash) throw refuse('FILE_CHANGED', 409);
      const action = { id: newId(), type: 'file_write', createdAt: new Date().toISOString(), status: 'pending', source: 'link-assistant',
        label: `${chat || 'An assistant'} wants to ${current === null ? 'create' : 'change'} ${shown}`, targetFilePath: shown, fullPath: full,
        currentCode: current ?? '', newContent: content, expectedHash: expectedHash || null,
        patchDescription: `Proposed by ${chat || 'an assistant'} through JACO Link (${current === null ? 'new file' : 'whole file'}, ${content.split('\n').length} lines).` };
      queue(action);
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
    /** A read-only command runs now; anything else waits for the operator's approval. */
    async proposeRun({ command, timeoutMs, chat }) {
      need('act');
      const words = splitCommand(command);
      const action = { id: newId(), type: 'terminal_exec', createdAt: new Date().toISOString(), status: 'pending', source: 'link-assistant',
        label: `${chat || 'An assistant'} wants to run: ${words.join(' ').slice(0, 120)}`, command: words.join(' '), executable: words[0], args: words.slice(1),
        timeoutMs: Math.min(Math.max(Number(timeoutMs) || 30_000, 1000), 120_000) };
      if (isReadOnlyCommand(words)) {
        action.status = 'approved'; queue(action);
        await readOnlyRun(action);
        return { actionId: action.id, ...this.status(action.id), ranWithoutApproval: true };
      }
      queue(action);
      return { actionId: action.id, status: 'PENDING_APPROVAL' };
    },
    status(id) {
      const action = find(String(id ?? ''));
      if (!action || action.source !== 'link-assistant') throw refuse('NOT_FOUND', 404);
      const state = { pending: 'PENDING_APPROVAL', approved: 'RUNNING', rejected: 'REJECTED', executed: 'DONE', failed: 'FAILED' }[action.status] || 'UNKNOWN';
      const result = action.result && typeof action.result === 'object' ? action.result : null;
      return { status: state, type: action.type === 'file_write' ? 'write' : 'run', path: action.targetFilePath || undefined, command: action.command || undefined,
        ...(result ? { exitCode: result.exitCode ?? undefined, output: typeof result.output === 'string' ? result.output.slice(-MAX_OUTPUT) : undefined, truncated: result.truncated === true || undefined, beforeHash: result.beforeHash, afterHash: result.afterHash } : {}) };
    },
  };
}
