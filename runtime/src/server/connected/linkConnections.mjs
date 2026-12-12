// Which MCP connections of this computer the operator shares with assistants on their JACO account (ChatGPT, Claude,
// ...), and calls through them. Nothing is shared until the operator chooses "read" or "full" here. A share never gives
// more than JACO's own agents have: the MCP host still applies the standing mandate, switches, agent access and deny
// lists to every call.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { outgoingSpendCheck } from './spendGuard.mjs';

const MAX_TEXT = 120_000, MAX_TOOLS = 60, MAX_NAMES = 200, CALL_MS = 40_000;
export const SHARE_ACCESS = ['off', 'read', 'full'];
// Built-in servers work on this computer itself (files, shell, browser, credentials, JACO). Only these look outward.
const SHAREABLE_BUILT_IN = new Set(['cloudflare', 'jobbi', 'frantic']);
// Which servers are built in differs between Lite and full, so the names that mean "this computer" are fixed here.
const RESERVED = new Set(['shell', 'filesystem', 'git', 'repo', 'editor', 'browser', 'remote', 'connect', 'jaco', 'fetch', 'agentgigs']);
const OWN_SCRIPT = /(?:^|[\\/])jaco-[a-z0-9-]+\.mjs$/i;
const PRIVATE_PATH = /(?:^|[\\/])\.(?:env(?:\.[^\\/]*)?|jaco|git|ssh)(?:[\\/]|$)/i;
const PATH_KEY = /path|source|destination|file|target|dir|uri|url/i;
// Money leaves only after the operator has approved it in JACO, whatever is shared.
const PAYMENT = new Set(['pay', 'payment', 'payments', 'payout', 'payouts', 'charge', 'purchase', 'buy', 'checkout', 'refund', 'withdraw', 'transfer', 'topup', 'subscribe', 'subscription', 'subscriptions', 'settle']);
const refuse = (code, status = 409) => Object.assign(new Error(code), { status });
const fingerprintOf = def => crypto.createHash('sha256').update(JSON.stringify([def.transport || 'stdio', def.command, def.args, def.env, def.cwd, def.url, def.tokenEnv])).digest('hex');
const worksHere = (id, def) => RESERVED.has(id) || def.localBridge === true || [def.command, ...(def.args || [])].some(part => OWN_SCRIPT.test(String(part ?? '')));
const pays = (tool, args = {}) => tool.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).some(word => PAYMENT.has(word))
  || outgoingSpendCheck({ type: 'invoke-worker', data: { name: tool, prompt: JSON.stringify(args) } }) !== null;
function namesPrivatePath(value, key = '') {
  if (typeof value === 'string') return PATH_KEY.test(key) && PRIVATE_PATH.test(value);
  return Boolean(value) && typeof value === 'object' && Object.entries(value).some(([k, v]) => namesPrivatePath(v, Array.isArray(value) ? key : k));
}

/**
 * @param {{host:any, file:string, canRead?:()=>boolean, canChange?:()=>boolean}} options the operator's switches for
 *   MCP reads and MCP changes
 */
export function createLinkConnections({ host, file, canRead = () => true, canChange = () => true }) {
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
  /** One row per connection that can be shared. A share counts only for the exact server the operator saw. */
  const rows = () => {
    const shared = read(), definitions = host.servers();
    return host.status().filter(s => definitions[s.id] && !definitions[s.id].validationError && !worksHere(s.id, definitions[s.id]) && (!s.builtIn || SHAREABLE_BUILT_IN.has(s.id)))
      .map(s => {
        const fingerprint = fingerprintOf(definitions[s.id]), share = Object.hasOwn(shared, s.id) ? shared[s.id] : null;
        const chosen = share?.fingerprint === fingerprint && ['read', 'full'].includes(share.access) ? share.access : 'off';
        const changeable = s.agentAccess === 'write';
        return { id: s.id, name: String(s.name || s.id).slice(0, 80), role: String(s.role || '').slice(0, 300), status: s.status, command: s.command, fingerprint,
          available: s.agentAccess !== 'off', changeable, access: chosen === 'full' && !changeable ? 'read' : chosen, changed: Boolean(share) && share.fingerprint !== fingerprint, tools: s.tools };
      });
  };
  const open = (id, change = false) => {
    if (!canRead()) throw refuse('TASK_TURNED_OFF_BY_OPERATOR:mcp-call');
    if (change && !canChange()) throw refuse('TASK_TURNED_OFF_BY_OPERATOR:mcp-write');
    const row = rows().find(r => r.id === id);
    if (!row || row.access === 'off' || !row.available) throw refuse('CONNECTION_NOT_SHARED', 403);
    if (change && row.access !== 'full') throw refuse('CONNECTION_IS_READ_ONLY', 403);
    return row;
  };
  const offered = row => row.tools.filter(t => t.agentAllowed && (t.readOnly || (row.access === 'full' && canChange() && !pays(t.name))));
  // The host's message can hold paths or provider detail; only its code leaves the computer.
  const codeOf = error => /^[A-Z][A-Z0-9_]{2,80}/.exec(String(error?.message || ''))?.[0];
  const start = async id => { try { await host.start(id); } catch { throw refuse('CONNECTION_NOT_READY', 503); } };

  function answerOf(id, tool, result) {
    const blocks = Array.isArray(result?.content) ? result.content : [];
    const parts = blocks.map(b => b?.type === 'text' ? String(b.text ?? '') : typeof b?.resource?.text === 'string' ? b.resource.text : b?.type === 'resource_link' ? String(b.uri || '') : `[${String(b?.type || 'content').slice(0, 40)} not shown]`);
    let text = parts.join('\n');
    if (!text && result?.structuredContent !== undefined) text = JSON.stringify(result.structuredContent);
    return { connection: id, tool, isError: result?.isError === true, text: text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '\n[cut: the answer was longer]' : text };
  }
  async function prepare(id, tool, args, change) {
    open(id, change);
    if (typeof tool !== 'string' || !tool || tool.length > 128) throw refuse('TOOL_INVALID', 400);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw refuse('ARGUMENTS_INVALID', 400);
    if (namesPrivatePath(args)) throw refuse('PRIVATE_PATH', 403);
    if (change && pays(tool, args)) throw refuse('PAYMENT_NEEDS_OPERATOR', 403);
    // A start can take minutes; the operator may have turned the share off meanwhile.
    try { await start(id); } catch (error) { throw change ? refuse(error.message, 409) : error; } // 409: nothing was sent
    open(id, change);
  }
  return {
    /** For the operator's own screen on this computer. */
    choices: () => rows().map(({ tools, ...row }) => row),
    /** fingerprint: the server the operator saw. Turning a share off never needs it. */
    setShared(id, access, fingerprint) {
      if (!SHARE_ACCESS.includes(access)) throw refuse('SHARE_ACCESS_INVALID', 400);
      const row = rows().find(r => r.id === id), next = read();
      if (access === 'off') delete next[id];
      else {
        if (!row) throw refuse('CONNECTION_NOT_SHAREABLE', 404);
        if (row.fingerprint !== fingerprint) throw refuse('CONNECTION_CHANGED', 409);
        if (access === 'full' && !row.changeable) throw refuse('AGENT_ACCESS_IS_READ_ONLY', 409);
        next[id] = { access, fingerprint };
      }
      write(next);
      return { id, access };
    },
    /** For assistants: only what is shared. */
    shared: () => (canRead() ? rows() : []).filter(r => r.access !== 'off' && r.available).map(({ id, name, role, status, access }) => ({ connection: id, name, role, status, access })),
    async tools(id) {
      open(id);
      await start(id);
      const row = open(id), listed = [], left = [];
      let size = 0;
      for (const t of offered(row)) {
        const item = { name: t.name, description: String(t.description || '').slice(0, 600), inputSchema: t.inputSchema || { type: 'object' }, changes: !t.readOnly };
        const length = JSON.stringify(item).length;
        if (listed.length >= MAX_TOOLS || size + length > MAX_TEXT) { left.push(t.name); continue; }
        size += length; listed.push(item);
      }
      return { connection: id, access: row.access, tools: listed, ...(left.length ? { toolsNotShown: left.length, otherToolNames: left.slice(0, MAX_NAMES) } : {}) };
    },
    /** Read-only tools. */
    async call(id, tool, args = {}) {
      await prepare(id, tool, args, false);
      let result;
      try { result = await host.call(id, tool, args, { actor: 'agent', readOnly: true, timeoutMs: CALL_MS }); }
      catch (error) { throw refuse(codeOf(error) || 'CONNECTION_CALL_FAILED', 409); }
      open(id); // turned off while it ran: the answer stays here
      return answerOf(id, tool, result);
    },
    /** Any tool of a connection with full access. A 4xx refusal means nothing was sent; 503 means nobody knows. */
    async change(id, tool, args = {}) {
      await prepare(id, tool, args, true);
      let result;
      try { result = await host.call(id, tool, args, { actor: 'agent', readOnly: false, timeoutMs: CALL_MS }); }
      catch (error) { throw error?.dispatchState === 'NOT_DISPATCHED' ? refuse(codeOf(error) || 'CONNECTION_CALL_REFUSED', 409) : refuse('OUTCOME_UNKNOWN', 503); }
      try { open(id, true); } catch { return { connection: id, tool, isError: false, text: '[The tool ran. Sharing was turned off meanwhile, so its answer is not shown.]' }; }
      return answerOf(id, tool, result);
    },
  };
}
