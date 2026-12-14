import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

// One owner for client configuration. Never replaces a pre-existing JACO entry or trust settings.
export const SERVER_NAME = 'jaco-editor';
export function clientConfig(client, { project, home = os.homedir(), command = process.execPath, entry, runtimeUrl, workplaceUrl, platform = process.platform, env = process.env }) {
  const server = { command, args: [entry], env: { JACO_RUNTIME_URL: runtimeUrl, JACO_WORKPLACE_URL: workplaceUrl } };
  if (client === 'claude') return { file: path.join(project, '.mcp.json'), key: 'mcpServers', server };
  // User-level clients: one entry for every project.
  if (client === 'claude-desktop') {
    const dir = platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude')
      : platform === 'win32' ? path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude') : path.join(home, '.config', 'Claude');
    return { file: path.join(dir, 'claude_desktop_config.json'), key: 'mcpServers', server };
  }
  if (client === 'gemini') return { file: path.join(home, '.gemini', 'settings.json'), key: 'mcpServers', server };
  if (client === 'vscode') return { file: path.join(project, '.vscode', 'mcp.json'), key: 'servers', server: { type: 'stdio', ...server } };
  if (client === 'codex') return { file: path.join(home, '.codex', 'config.toml'), server,
    block: '\n[mcp_servers.jaco-editor]\ncommand = ' + JSON.stringify(command) + '\nargs = ' + JSON.stringify([entry]) +
      '\n[mcp_servers.jaco-editor.env]\nJACO_RUNTIME_URL = ' + JSON.stringify(runtimeUrl) + '\nJACO_WORKPLACE_URL = ' + JSON.stringify(workplaceUrl) + '\n' };
  throw Error('UNKNOWN_CLIENT');
}
export function installClient(config) {
  // Reject symlinks at every existing path segment before touching client configuration.
  let cursor = config.file;
  while (cursor !== path.dirname(cursor)) {
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) throw Error('CONFIG_SYMLINK');
    cursor = path.dirname(cursor);
  }
  const exists = fs.existsSync(config.file);
  const before = exists ? fs.readFileSync(config.file, 'utf8') : '';
  if (Buffer.byteLength(before) > 512 * 1024) throw Error('CONFIG_TOO_LARGE');
  let after;
  if (config.block) {
    if (/^\s*\[mcp_servers\.(?:"jaco-editor"|'jaco-editor'|jaco-editor)(?:\]|\.)/m.test(before)) throw Error('JACO_ALREADY_CONFIGURED');
    after = before + config.block;
  } else {
    let doc;
    try { doc = before ? JSON.parse(before) : {}; } catch { throw Error('CONFIG_NEEDS_REVIEW'); }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) || (doc[config.key] && (typeof doc[config.key] !== 'object' || Array.isArray(doc[config.key])))) throw Error('CONFIG_NEEDS_REVIEW');
    if (doc[config.key]?.['jaco-editor']) throw Error('JACO_ALREADY_CONFIGURED');
    doc[config.key] = { ...doc[config.key], 'jaco-editor': config.server };
    after = JSON.stringify(doc, null, 2) + '\n';
  }
  fs.mkdirSync(path.dirname(config.file), { recursive: true });
  const backup = exists ? config.file + '.jaco-backup-' + crypto.randomUUID() : null;
  if (backup) fs.copyFileSync(config.file, backup, fs.constants.COPYFILE_EXCL);
  if (exists && fs.readFileSync(config.file, 'utf8') !== before) throw Error('CONFIG_CHANGED_RETRY');
  // Exclusive creation for a new config; existing files retain a recovery copy.
  if (!exists) fs.writeFileSync(config.file, after, { flag: 'wx', mode: 0o600 });
  else {
    const temp = config.file + '.' + crypto.randomUUID() + '.tmp';
    fs.writeFileSync(temp, after, { flag: 'wx', mode: fs.statSync(config.file).mode & 0o777 });
    try {
      if (fs.readFileSync(config.file, 'utf8') !== before) throw Error('CONFIG_CHANGED_RETRY');
      fs.renameSync(temp, config.file);
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
  }
  return { state: 'CONFIGURED', file: config.file, backup, next: 'Restart the client, open the project and approve JACO MCP there. Configuration is not the same as an active client.' };
}

const USER_CLIENTS = ['claude-desktop', 'claude-code', 'gemini'];
const LABEL = { 'claude-desktop': 'Claude Desktop', 'claude-code': 'Claude Code', gemini: 'Gemini CLI' };
const HELP = [
  'Usage: jaco-lite connect [claude-desktop] [claude-code] [gemini] [all] [--dry-run]',
  '',
  'Adds the JACO editor tools to the AI clients on this computer, once, for every project. With no client named it',
  'connects the ones it finds. An existing config file is backed up first, other servers are left alone, and running it',
  'again changes nothing. Restart the client afterwards. JACO itself must be running (jaco-lite) for the tools to answer.',
  'Web chats such as claude.ai, ChatGPT, Gemini and Muse run in the cloud and cannot read this: use JACO Link for those.',
].join('\n');
const MESSAGE = {
  CONFIG_NEEDS_REVIEW: 'its config file is not plain JSON that JACO can safely edit; nothing was changed. Add the entry by hand.',
  CONFIG_TOO_LARGE: 'its config file is unusually large; nothing was changed.',
  CONFIG_SYMLINK: 'its config path goes through a symbolic link; nothing was changed.',
  CONFIG_CHANGED_RETRY: 'its config changed while JACO was reading it; nothing was changed. Close the client and run again.',
};

/** Which user-level clients look installed: their config folder exists, or (Claude Code) the command is on the PATH. */
export function detectClients({ home = os.homedir(), env = process.env, platform = process.platform, run = spawnSync, exists = fs.existsSync } = {}) {
  const found = [];
  const base = { project: home, home, env, platform };
  if (exists(path.dirname(clientConfig('claude-desktop', base).file))) found.push('claude-desktop');
  const probe = run(platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8' });
  if (probe.status === 0) found.push('claude-code');
  if (exists(path.dirname(clientConfig('gemini', base).file))) found.push('gemini');
  return found;
}

function connectClaudeCode({ entry, command, runtimeUrl, workplaceUrl, run, dry }) {
  const known = run('claude', ['mcp', 'get', SERVER_NAME], { encoding: 'utf8' });
  // A same-named entry in some project's .mcp.json does not count: only the user-level one is for every project.
  if (known.status === 0 && /Scope:\s*User/i.test(String(known.stdout || ''))) return { state: 'ALREADY' };
  const args = ['mcp', 'add', '--scope', 'user', '-e', 'JACO_RUNTIME_URL=' + runtimeUrl, '-e', 'JACO_WORKPLACE_URL=' + workplaceUrl, SERVER_NAME, '--', command, entry];
  if (dry) return { state: 'WOULD', detail: 'claude ' + args.join(' ') };
  const added = run('claude', args, { encoding: 'utf8' });
  if (added.status !== 0) throw Error('claude mcp add failed: ' + String(added.stderr || added.error?.message || 'unknown error').trim().slice(0, 300));
  return { state: 'CONFIGURED' };
}

/** `jaco-lite connect`. Returns an exit code. Nothing is printed that came from a config file. */
export function runConnectCli(argv, { entry, runtimeUrl = 'http://127.0.0.1:3000', workplaceUrl = 'http://127.0.0.1:2995', command = process.execPath,
  home = os.homedir(), env = process.env, platform = process.platform, run = spawnSync, out = line => process.stdout.write(line + '\n'), err = line => process.stderr.write(line + '\n') } = {}) {
  const dry = argv.includes('--dry-run');
  if (argv.includes('--help') || argv.includes('-h')) { out(HELP); return 0; }
  const named = argv.filter(a => !a.startsWith('-'));
  const unknown = [...argv.filter(a => a.startsWith('-') && a !== '--dry-run'), ...named.filter(a => a !== 'all' && !USER_CLIENTS.includes(a))];
  if (unknown.length) { err('jaco-lite connect: unknown ' + JSON.stringify(unknown[0]) + '. Try: jaco-lite connect --help'); return 2; }
  if (!entry || !fs.existsSync(entry)) { err('jaco-lite connect: the JACO editor tools are missing from this installation. Run: jaco-lite update'); return 3; }
  let targets = named.includes('all') ? USER_CLIENTS : named;
  if (!targets.length) {
    targets = detectClients({ home, env, platform, run });
    if (!targets.length) { out('No supported AI client found (Claude Desktop, Claude Code, Gemini CLI). Install one and run this again, or name it: jaco-lite connect gemini'); return 0; }
    out('Found: ' + targets.map(t => LABEL[t]).join(', '));
  }
  let failed = 0;
  for (const client of [...new Set(targets)]) {
    try {
      const options = { project: home, home, command, entry, runtimeUrl, workplaceUrl, platform, env };
      if (client === 'claude-code') {
        const r = connectClaudeCode({ entry, command, runtimeUrl, workplaceUrl, run, dry });
        out(`${LABEL[client]}: ${r.state === 'ALREADY' ? 'already connected.' : r.state === 'WOULD' ? 'would run ' + r.detail : 'connected for every project.'}`);
        continue;
      }
      const config = clientConfig(client, options);
      if (dry) { out(`${LABEL[client]}: would add "${SERVER_NAME}" to ${config.file}`); continue; }
      const r = installClient(config);
      out(`${LABEL[client]}: connected. Edited ${r.file}${r.backup ? ', backup at ' + r.backup : ''}.`);
    } catch (e) {
      if (e.message === 'JACO_ALREADY_CONFIGURED') { out(`${LABEL[client]}: already connected.`); continue; }
      failed += 1;
      err(`${LABEL[client]}: ${MESSAGE[e.message] || String(e.message).slice(0, 300)}`);
    }
  }
  if (!dry && failed < targets.length) out('Restart the client, then start JACO with: jaco-lite');
  return failed ? 1 : 0;
}
