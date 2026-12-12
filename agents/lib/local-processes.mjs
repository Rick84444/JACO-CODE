// Programs on this computer that keep running: start, read, write to, stop. Plus the plain terminal an assistant gets
// when the operator gave it full access to the computer: any program, any folder, pipes and redirects included.
// Two things stay out of reach, because they are what keeps outsiders out: JACO's own logins, keys and sharing choices
// (OPERATOR_SETTINGS), and the keys in JACO's environment (openEnv). Work runs below normal priority, so the operator's
// own programs stay responsive.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OPERATOR_SETTINGS } from './operator-action-guard.mjs';
import { findLocalExecutable } from './local-command-inventory.mjs';

const MAX_OUTPUT = 256 * 1024, MAX_READ = 60 * 1024, MAX_PROCESSES = 16, MAX_WAIT_S = 30;
const PRIVATE_ENV = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|^JACO_|^GATEWAY_/i;
export const openEnv = (env = process.env) => ({ ...Object.fromEntries(Object.entries(env).filter(([name]) => !PRIVATE_ENV.test(name))), GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1', PYTHONUNBUFFERED: '1' });

const quote = value => `'${String(value).replace(/'/g, "''")}'`;
const line = (command, args) => [command, ...args].join(' ');
/** How a command is started: a program directly, anything else (pipes, cmdlets, .cmd files) by the computer's own shell. */
export function launchOf(command, args = [], { env = process.env, platform = process.platform } = {}) {
  if (typeof command !== 'string' || !command.trim() || command.length > 32_000 || command.includes('\0')) throw Error('COMMAND_INVALID');
  if (!Array.isArray(args) || args.length > 256 || args.some(a => typeof a !== 'string' || a.includes('\0'))) throw Error('ARGUMENTS_INVALID');
  const name = command.trim(), program = args.length || !/\s/.test(name) ? (path.isAbsolute(name) && /\.(?:exe|com)$/i.test(name) && fs.existsSync(name) ? name : findLocalExecutable(name, { env, platform })) : null;
  if (program) return { file: program, args };
  if (platform !== 'win32') return { file: '/bin/sh', args: args.length ? ['-c', '"$0" "$@"', name, ...args] : ['-c', name] };
  const shell = findLocalExecutable('pwsh', { env, platform }) || findLocalExecutable('powershell', { env, platform });
  if (!shell) throw Error('SHELL_NOT_FOUND');
  const text = args.length ? `& ${[name, ...args].map(quote).join(' ')}` : name;
  return { file: shell, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8;${text}\n; if ($LASTEXITCODE) { exit $LASTEXITCODE }`] };
}

/** Ends a program and everything it started. */
export function stopTree(child, platform = process.platform) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
}

export class LocalProcesses {
  constructor({ workspace, env = process.env, platform = process.platform }) {
    Object.assign(this, { workspace: path.resolve(workspace), env, platform }); this.items = new Map();
  }
  /** Starts a program. `launch` is set when the caller has already decided how it is started. */
  start({ command, args = [], cwd = '.', launch = null, env = openEnv(this.env) }) {
    if (OPERATOR_SETTINGS.test(line(command, args))) throw Error('JACO_SETTINGS_ARE_THE_OPERATORS');
    const running = [...this.items.values()].filter(p => p.running);
    if (running.length >= MAX_PROCESSES) throw Error('TOO_MANY_PROCESSES: stop one with process_stop');
    const where = path.resolve(this.workspace, String(cwd || '.'));
    if (!fs.existsSync(where) || !fs.statSync(where).isDirectory()) throw Error('FOLDER_NOT_FOUND');
    const how = launch || launchOf(command, args, { env: this.env, platform: this.platform });
    const child = spawn(how.file, how.args, { cwd: where, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: this.platform !== 'win32' });
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it runs anyway */ }
    const item = { id: randomUUID().slice(0, 8), command: line(command, args).slice(0, 300), cwd: where, startedAt: new Date().toISOString(), running: true, exitCode: null, output: '', dropped: 0, seen: 0, child, wake: new Set() };
    const wake = () => { for (const fn of item.wake) fn(); item.wake.clear(); };
    const take = text => {
      item.output += text;
      if (item.output.length > MAX_OUTPUT) { item.dropped += item.output.length - MAX_OUTPUT; item.output = item.output.slice(-MAX_OUTPUT); }
      wake();
    };
    for (const stream of [child.stdout, child.stderr]) { stream.setEncoding('utf8'); stream.on('data', take); }
    child.stdin.on('error', () => {});
    item.done = new Promise(resolve => {
      const end = code => { if (!item.running) return; item.running = false; item.exitCode = Number.isInteger(code) ? code : null; item.endedAt = Date.now(); wake(); resolve(); };
      child.once('error', error => { take(`[could not start: ${error.code || 'unknown'}]`); end(null); });
      child.once('close', end);
    });
    for (const old of [...this.items.values()].filter(p => !p.running).sort((a, b) => a.endedAt - b.endedAt).slice(0, Math.max(0, this.items.size - 2 * MAX_PROCESSES))) this.items.delete(old.id);
    this.items.set(item.id, item);
    return item;
  }
  get(id) { const item = this.items.get(String(id)); if (!item) throw Error('PROCESS_NOT_FOUND: see process_list'); return item; }
  /** New output since the last read. Waits until there is some, the program ends or the time is up. */
  async read({ id, waitSeconds = 0 }) {
    const item = this.get(id), end = Date.now() + Math.min(MAX_WAIT_S, Math.max(0, Number(waitSeconds) || 0)) * 1000;
    const fresh = () => item.dropped + item.output.length > item.seen;
    while (item.running && !fresh() && Date.now() < end) await new Promise(resolve => { const timer = setTimeout(resolve, end - Date.now()); item.wake.add(() => { clearTimeout(timer); resolve(); }); });
    if (item.running && fresh()) await new Promise(resolve => setTimeout(resolve, 150)); // the rest of the same print
    const from = Math.max(0, item.seen - item.dropped), text = item.output.slice(from, from + MAX_READ);
    const lost = Math.max(0, item.dropped - item.seen);
    item.seen = item.dropped + from + text.length;
    return { id: item.id, running: item.running, exitCode: item.exitCode, output: text, ...(lost ? { outputLost: lost } : {}), ...(fresh() ? { more: true } : {}) };
  }
  async write({ id, input, enter = true, waitSeconds = 5 }) {
    const item = this.get(id);
    if (!item.running) throw Error('PROCESS_HAS_ENDED');
    if (typeof input !== 'string' || input.length > 100_000) throw Error('INPUT_INVALID');
    if (OPERATOR_SETTINGS.test(input)) throw Error('JACO_SETTINGS_ARE_THE_OPERATORS');
    item.child.stdin.write(input + (enter === false ? '' : '\n'));
    return this.read({ id, waitSeconds });
  }
  async stop({ id }) {
    const item = this.get(id);
    stopTree(item.child, this.platform);
    // Windows may need many seconds to end a program with its children; the answer must tell how it went.
    const ended = ms => { let timer; return Promise.race([item.done, new Promise(resolve => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer)); };
    await ended(20_000);
    if (item.running) { item.child.kill('SIGKILL'); await ended(2000); }
    return { id: item.id, running: item.running, exitCode: item.exitCode };
  }
  list() { return { processes: [...this.items.values()].map(({ id, command, cwd, startedAt, running, exitCode }) => ({ id, command, cwd, startedAt, running, exitCode })) }; }
  stopAll() { for (const item of this.items.values()) if (item.running) stopTree(item.child, this.platform); }
  /** One command to its end, with the same answer as SafeShell.run. */
  async run({ command, args = [], cwd, timeoutSeconds }) {
    const began = Date.now(), item = this.start({ command, args, cwd });
    item.child.stdin.end();
    let timer, timedOut = false;
    await Promise.race([item.done, new Promise(resolve => { timer = setTimeout(() => { timedOut = true; resolve(); }, Math.min(300, Math.max(1, Number(timeoutSeconds) || 120)) * 1000); })]);
    clearTimeout(timer);
    if (timedOut) await this.stop({ id: item.id });
    this.items.delete(item.id);
    return { ok: !timedOut && item.exitCode === 0, exitCode: item.exitCode, timedOut, stdout: item.output.slice(-MAX_READ * 2), truncated: item.dropped > 0 || item.output.length > MAX_READ * 2, durationMs: Date.now() - began,
      ...(timedOut ? { reason: 'It took too long and was stopped. Start it with process_start instead.' } : {}) };
  }
}
