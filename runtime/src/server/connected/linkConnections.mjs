// Which MCP connections of this computer the operator shares with assistants on their JACO account (ChatGPT, Claude,
// ...) and read-only calls through them. Nothing is shared until the operator turns it on here. The MCP host still
// decides every call: standing mandate, switches, agent access and deny lists apply as for any agent.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_TEXT = 120_000, MAX_TOOLS = 60, CALL_MS = 40_000;
// Built-in servers work on this computer itself (files, shell, browser, credentials, JACO). Only these look outward.
const SHAREABLE_BUILT_IN = new Set(['cloudflare', 'jobbi', 'frantic']);
const refuse = (code, status = 409) => Object.assign(new Error(code), { status });
/** A share follows what the operator saw. A changed command or address under the same id is not shared. */
const fingerprint = def => crypto.createHash('sha256').update(JSON.stringify([def.transport || 'stdio', def.command, def.args, def.env, def.cwd, def.url, def.tokenEnv])).digest('hex');

/** @param {{host:any, file:string, canRead?:()=>boolean}} options canRead: the operator's switch for MCP reads */
export function createLinkConnections({ host, file, canRead = () => true }) {
  const read = () => {
    try { const value = JSON.parse(fs.readFileSync(file, 'utf8'))?.shared; return value && typeof value === 'object' ? value : {}; }
    catch { return {}; } // unreadable means nothing is shared
  };
  const write = shared => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ shared }, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(temp, file);
  };
  /** One row per connection that can be shared, with whether it is. */
  const rows = () => {
    const shared = read(), definitions = host.servers();
    return host.status().filter(s => definitions[s.id] && !definitions[s.id].validationError && definitions[s.id].localBridge !== true && (!s.builtIn || SHAREABLE_BUILT_IN.has(s.id)))
      .map(s => ({ id: s.id, name: String(s.name || s.id).slice(0, 80), role: String(s.role || '').slice(0, 300), status: s.status, available: s.agentAccess !== 'off', shared: Object.hasOwn(shared, s.id) && shared[s.id] === fingerprint(definitions[s.id]), tools: s.tools }));
  };
  const open = id => {
    if (!canRead()) throw refuse('TASK_TURNED_OFF_BY_OPERATOR:mcp-call');
    const row = rows().find(r => r.id === id);
    if (!row?.shared || !row.available) throw refuse('CONNECTION_NOT_SHARED', 403);
    return row;
  };
  const readTools = row => row.tools.filter(t => t.readOnly && t.agentAllowed);
  return {
    /** For the operator's own screen on this computer. */
    choices: () => rows().map(({ tools, ...row }) => row),
    setShared(id, shared) {
      const row = rows().find(r => r.id === id);
      if (!row) throw refuse('CONNECTION_NOT_SHAREABLE', 404);
      const next = read();
      if (shared) next[id] = fingerprint(host.servers()[id]); else delete next[id];
      write(next);
      return { id, shared: Boolean(shared) };
    },
    /** For assistants: only what is shared. */
    shared: () => (canRead() ? rows() : []).filter(r => r.shared && r.available).map(({ id, name, role, status }) => ({ connection: id, name, role, status })),
    async tools(id) {
      open(id);
      try { await host.start(id); } catch { throw refuse('CONNECTION_NOT_READY', 503); }
      const tools = readTools(open(id));
      const listed = [];
      let size = 0;
      for (const t of tools) {
        const item = { name: t.name, description: String(t.description || '').slice(0, 600), inputSchema: t.inputSchema || { type: 'object' } };
        size += JSON.stringify(item).length;
        if (listed.length >= MAX_TOOLS || size > MAX_TEXT) break;
        listed.push(item);
      }
      return { connection: id, tools: listed, ...(listed.length < tools.length ? { toolsNotShown: tools.length - listed.length } : {}) };
    },
    async call(id, tool, args = {}) {
      open(id);
      if (typeof tool !== 'string' || !tool || tool.length > 128) throw refuse('TOOL_INVALID', 400);
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw refuse('ARGUMENTS_INVALID', 400);
      let result;
      try { result = await host.call(id, tool, args, { actor: 'agent', readOnly: true, timeoutMs: CALL_MS }); }
      catch (error) {
        // The host's message can hold paths or provider detail; only its code leaves the computer.
        const code = /^[A-Z][A-Z0-9_]{2,80}/.exec(String(error?.message || ''))?.[0];
        throw refuse(code || 'CONNECTION_CALL_FAILED', 409);
      }
      const blocks = Array.isArray(result?.content) ? result.content : [];
      const parts = blocks.map(b => b?.type === 'text' ? String(b.text ?? '') : typeof b?.resource?.text === 'string' ? b.resource.text : b?.type === 'resource_link' ? String(b.uri || '') : `[${String(b?.type || 'content').slice(0, 40)} not shown]`);
      let text = parts.join('\n');
      if (!text && result?.structuredContent !== undefined) text = JSON.stringify(result.structuredContent);
      return { connection: id, tool, isError: result?.isError === true, text: text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '\n[cut: the answer was longer]' : text };
    },
  };
}
