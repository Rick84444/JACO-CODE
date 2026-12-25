// Which MCP connections of this computer the operator shares with assistants on their JACO account (ChatGPT, Claude,
// ...), and calls through them. Nothing is shared until the operator chooses "read" or "full" here. A share never gives
// more than JACO's own agents have: the MCP host still applies the standing mandate, switches, agent access and deny
// lists to every call.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { outgoingSpendCheck } from './spendGuard.mjs';
import { normalizeConnectionShare, connectionShareMatches } from './connectionShare.mjs';

// START_MS + CALL_MS stays below the 90 s JACO Link waits, so a call never runs after it was given up.
const MAX_TEXT = 120_000, MAX_TOOLS = 60, MAX_NAMES = 200, CALL_MS = 40_000, START_MS = 45_000;
export const SHARE_ACCESS = ['off', 'read', 'full'];
// Built-in servers work on this computer itself (files, shell, browser, credentials, JACO). Only these look outward.
const SHAREABLE_BUILT_IN = new Set(['cloudflare', 'jobbi', 'frantic']);
// Which servers are built in differs between Lite and full, so the names that mean "this computer" are fixed here.
const RESERVED = new Set(['shell', 'filesystem', 'git', 'repo', 'editor', 'browser', 'remote', 'connect', 'jaco', 'fetch', 'agentgigs']);
const OWN_SCRIPT = /(?:^|[\\/])jaco-[a-z0-9-]+\.mjs$/i;
const PRIVATE_PATH = /(?:^|[\\/])\.(?:env(?:\.[^\\/]*)?|jaco|git|ssh)(?:[\\/]|$)/i;
const PATH_KEY = /path|source|destination|file|target|dir|uri|url/i;
// Money leaves only after the operator has approved it in JACO, whatever is shared.
const PAYMENT_WORD = /^(?:pay|buy|charge|purchase|checkout|refund|withdraw|transfer|topup|subscribe|subscription|settle|settlement|donate|donation)s?$/;
const PAYMENT_PART = /payment|payout|withdrawal/, MONEY = /^(?:money|funds?|cash|eth|btc|usdc?|crypto|tokens?)$/;
const ACTS = /^(?:send|create|make|capture|submit|execute|confirm|initiate|pay|buy|donate|withdraw)$/;
const refuse = (code, status = 409) => Object.assign(new Error(code), { status });
const fingerprintOf = def => crypto.createHash('sha256').update(JSON.stringify([def.transport || 'stdio', def.command, def.args, def.env, def.cwd, def.url, def.tokenEnv, ...(def.probe ? [def.probe] : [])])).digest('hex');
const worksHere = (id, def) => RESERVED.has(id) || def.localBridge === true || [def.command, ...(def.args || [])].some(part => OWN_SCRIPT.test(String(part ?? '')));
const wordsOf = tool => tool.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/);
const namesPayment = words => words.some(w => PAYMENT_WORD.test(w) || PAYMENT_PART.test(w)) || (words.includes('send') && words.some(w => MONEY.test(w)));
/** A tool that says it only reads may list payments, but not make one. */
const pays = (tool, reads, args = {}) => {
  const words = wordsOf(tool);
  if (reads) return namesPayment(words) && words.some(w => ACTS.test(w));
  return namesPayment(words) || outgoingSpendCheck({ type: 'invoke-worker', data: { name: tool, prompt: JSON.stringify(args) } }) !== null;
};
function namesPrivatePath(value, key = '') {
  if (typeof value === 'string') return PATH_KEY.test(key) && PRIVATE_PATH.test(value);
  return Boolean(value) && typeof value === 'object' && Object.entries(value).some(([k, v]) => namesPrivatePath(v, Array.isArray(value) ? key : k));
}

/**
 * @param {{host:any, file:string, canRead?:()=>boolean, canChange?:()=>boolean}} options the operator's switches for
 *   MCP reads and MCP changes
 */
export function createLinkConnections({ host, file, canRead = () => true, canChange = () => true, startMs = START_MS }) {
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
  /**
   * A share that stopped applying is ended for good: it must not come back because the server, or the agent access,
   * was changed back. Runs on every configuration change in JACO and, for edits made in the file, at every read.
   */
  const current = definitions => {
    const shared = read(), next = {};
    for (const [id, share] of Object.entries(shared)) {
      const def = Object.hasOwn(definitions, id) ? definitions[id] : null;
      if (!def || def.validationError) continue;
      next[id] = normalizeConnectionShare(share, fingerprintOf(def), def.agentAccess, crypto.randomUUID());
    }
    if (JSON.stringify(next) !== JSON.stringify(shared)) { try { write(next); } catch { /* still applied below; stored at the next read */ } }
    return next;
  };
  host.onConfigChange = () => { current(host.servers()); };
  /** One row per connection that can be shared. A share counts only for the exact server the operator saw. */
  const rows = () => {
    const definitions = host.servers(), shared = current(definitions);
    return host.status().filter(s => definitions[s.id] && !definitions[s.id].validationError && !worksHere(s.id, definitions[s.id]) && (!s.builtIn || SHAREABLE_BUILT_IN.has(s.id)))
      .map(s => {
        const fingerprint = fingerprintOf(definitions[s.id]), share = Object.hasOwn(shared, s.id) ? shared[s.id] : null;
        const chosen = share?.fingerprint === fingerprint && ['read', 'full'].includes(share.access) ? share.access : 'off';
        const changeable = s.agentAccess === 'write';
        return { id: s.id, name: String(s.name || s.id).slice(0, 80), role: String(s.role || '').slice(0, 300), status: s.status, command: s.command, fingerprint,
          available: s.agentAccess !== 'off', changeable, access: chosen === 'full' && !changeable ? 'read' : chosen, changed: Boolean(share) && share.fingerprint !== fingerprint, revision: share?.revision ?? null, tools: s.tools };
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
  const sameShare = (id, change, snapshot) => {
    const row = open(id, change);
    if (!connectionShareMatches(snapshot,row))
      throw refuse('CONNECTION_SHARE_CHANGED', 409);
    return row;
  };
  const offered = row => row.tools.filter(t => t.agentAllowed && (t.readOnly || (row.access === 'full' && canChange())) && !pays(t.name, t.readOnly));
  // The host's message can hold paths or provider detail; only its code leaves the computer.
  const codeOf = error => /^[A-Z][A-Z0-9_]{2,80}/.exec(String(error?.message || ''))?.[0];
  const start = async id => {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('START_SLOW')), startMs); });
    try { await Promise.race([host.start(id), late]); } catch { throw refuse('CONNECTION_NOT_READY', 503); } finally { clearTimeout(timer); }
  };

  function answerOf(id, tool, result) {
    if (!result || typeof result !== 'object' || (!Array.isArray(result.content) && result.structuredContent === undefined) || (result.isError !== undefined && typeof result.isError !== 'boolean'))
      throw refuse('OUTCOME_UNKNOWN',503);
    const blocks = Array.isArray(result?.content) ? result.content : [];
    const parts = blocks.map(b => b?.type === 'text' ? String(b.text ?? '') : typeof b?.resource?.text === 'string' ? b.resource.text : b?.type === 'resource_link' ? String(b.uri || '') : `[${String(b?.type || 'content').slice(0, 40)} not shown]`);
    let text = parts.join('\n');
    if (!text && result?.structuredContent !== undefined) text = JSON.stringify(result.structuredContent);
    return { connection: id, tool, isError: result?.isError === true, text: text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '\n[cut: the answer was longer]' : text };
  }
  function checkDeadline(deadline) {
    if (deadline === undefined) return; // Local and ordinary Link calls do not acquire a reviewer lease.
    const now=Date.now();
    if (!Number.isSafeInteger(deadline) || deadline <= now || deadline > now + 60 * 60 * 1000)
      throw refuse('CONNECTION_REVIEW_EXPIRED',409);
  }
  async function prepare(id, tool, args, change, deadline) {
    checkDeadline(deadline);
    const snapshot = open(id, change);
    if (typeof tool !== 'string' || !tool || tool.length > 128) throw refuse('TOOL_INVALID', 400);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw refuse('ARGUMENTS_INVALID', 400);
    if (namesPrivatePath(args)) throw refuse('PRIVATE_PATH', 403);
    if (pays(tool, !change, args)) throw refuse('PAYMENT_NEEDS_OPERATOR', 403);
    // A start can take minutes; the operator may have turned the share off meanwhile.
    try { await start(id); } catch (error) { throw change ? refuse(error.message, 409) : error; } // 409: nothing was sent
    checkDeadline(deadline);
    sameShare(id, change, snapshot);
    return snapshot;
  }
  const dispatchGuard = (id, requested, args, change, snapshot, deadline) => ({name, readOnly}) => {
    checkDeadline(deadline);
    const row = sameShare(id, change, snapshot);
    // Compare the actual resolved tool, not a caller-controlled alias or stale catalog.
    if (pays(name, readOnly, args)) throw refuse('PAYMENT_NEEDS_OPERATOR',403);
    if (name !== requested) throw refuse('MCP_TOOL_UNKNOWN',409);
    if (!row.tools.some(t => t.name === name && t.agentAllowed && t.readOnly === readOnly)) throw refuse('MCP_TOOL_DENIED',403);
  };
  return {
    /** For the operator's own screen on this computer. */
    choices: () => rows().map(({ tools, revision, ...row }) => row),
    /** fingerprint: the server the operator saw. Turning a share off never needs it. */
    setShared(id, access, fingerprint) {
      if (!SHARE_ACCESS.includes(access)) throw refuse('SHARE_ACCESS_INVALID', 400);
      const row = rows().find(r => r.id === id), next = read();
      if (access === 'off') delete next[id];
      else {
        if (!row) throw refuse('CONNECTION_NOT_SHAREABLE', 404);
        if (row.fingerprint !== fingerprint) throw refuse('CONNECTION_CHANGED', 409);
        if (access === 'full' && !row.changeable) throw refuse('AGENT_ACCESS_IS_READ_ONLY', 409);
        next[id] = { access, fingerprint, revision: crypto.randomUUID() };
      }
      write(next);
      return { id, access };
    },
    /** For assistants: only what is shared. */
    shared: () => (canRead() ? rows() : []).filter(r => r.access !== 'off' && r.available).map(({ id, name, role, status, access }) => ({ connection: id, name, role, status, access })),
    async tools(id) {
      const snapshot = open(id);
      await start(id);
      const row = sameShare(id, false, snapshot), listed = [], left = [];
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
    async call(id, tool, args = {}, deadline = undefined) {
      const snapshot = await prepare(id, tool, args, false, deadline);
      let result;
      try { result = await host.call(id, tool, args, { actor: 'agent', readOnly: true, timeoutMs: CALL_MS, beforeDispatch: dispatchGuard(id,tool,args,false,snapshot,deadline) }); }
      catch (error) { throw refuse(codeOf(error) || 'CONNECTION_CALL_FAILED', 409); }
      checkDeadline(deadline);
      sameShare(id, false, snapshot); // revoked or replaced: the answer stays here
      return answerOf(id, tool, result);
    },
    /** Any tool of a connection with full access. A 4xx refusal means nothing was sent; 503 means nobody knows. */
    async change(id, tool, args = {}, deadline = undefined) {
      const snapshot = await prepare(id, tool, args, true, deadline);
      let result;
      try { result = await host.call(id, tool, args, { actor: 'agent', readOnly: false, timeoutMs: CALL_MS, beforeDispatch: dispatchGuard(id,tool,args,true,snapshot,deadline) }); }
      catch (error) {
        if (error?.dispatchState === 'NOT_DISPATCHED' && error.handedToServer !== true) throw refuse(codeOf(error) || 'CONNECTION_CALL_REFUSED', 409);
        // "Invalid params" usually means wrong arguments, but some servers also answer it after the tool has run.
        throw refuse(error?.dispatchState === 'NOT_DISPATCHED' ? 'SERVER_REFUSED' : 'OUTCOME_UNKNOWN', 503);
      }
      const answer = answerOf(id,tool,result), isError = answer.isError;
      try { checkDeadline(deadline); sameShare(id, true, snapshot); } catch { return { connection: id, tool, isError, resultWithheld:true, text: `[The tool ${isError ? 'reported an error' : 'ran'}. Sharing or the reviewer lease changed meanwhile, so its answer is not shown.]` }; }
      return answer;
    },
  };
}
