// Which MCP connections of this computer the operator shares with assistants on their JACO account (ChatGPT, Claude,
// ...), and calls through them. Nothing is shared until the operator chooses "read" or "full" here. A share never gives
// more than JACO's own agents have: the MCP host still applies the standing mandate, switches, agent access and deny
// lists to every call.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { outgoingSpendCheck } from './spendGuard.mjs';
import { callAuraMcpTool } from '../mcp/auraAgentMcpCall.mjs';
import { TERMINAL_TOOLS } from '../mcp/auraTerminals.mjs';

// An assistant gets an answer within WAIT_MS. A tool that needs longer goes on as a job, whose result is fetched later.
const MAX_TEXT = 120_000, MAX_ANSWER = 230_000, MAX_IMAGE = 170_000, MAX_TOOLS = 60, MAX_NAMES = 200;
const START_MS = 35_000, WAIT_MS = 40_000, RUN_MS = 330_000, MAX_JOBS = 40, KEEP_JOB_MS = 3_600_000;
export const SHARE_ACCESS = ['off', 'read', 'full'];
// The computer itself is one choice, so the operator does not have to know JACO's servers. JACO control, credentials
// and paid work are never part of it.
const COMPUTER = 'computer', COMPUTER_SERVERS = new Set(['shell', 'filesystem', 'git', 'browser', 'remote']);
// Other built-in servers look outward only when named here.
const SHAREABLE_BUILT_IN = new Set(['cloudflare', 'jobbi', 'frantic']);
// Which servers are built in differs between Lite and full, so the names that mean "this computer" are fixed here.
const RESERVED = new Set([COMPUTER, 'shell', 'filesystem', 'git', 'repo', 'editor', 'browser', 'remote', 'connect', 'jaco', 'fetch', 'agentgigs']);
const OWN_SCRIPT = /(?:^|[\\/])jaco-[a-z0-9-]+\.mjs$/i;
const PRIVATE_PATH = /(?:^|[\\/])\.(?:env(?:\.[^\\/]*)?|jaco|git|ssh)(?:[\\/]|$)/i;
const PATH_KEY = /cwd|path|source|destination|file|target|dir|uri|url/i;
// Money leaves only after the operator has approved it in JACO, whatever is shared.
const PAYMENT_WORD = /^(?:pay|buy|charge|purchase|checkout|refund|withdraw|transfer|topup|subscribe|subscription|settle|settlement|donate|donation)s?$/;
const PAYMENT_PART = /payment|payout|withdrawal/, MONEY = /^(?:money|funds?|cash|eth|btc|usdc?|crypto|tokens?)$/;
const ACTS = /^(?:send|create|make|capture|submit|execute|confirm|initiate|pay|buy|donate|withdraw)$/;
const refuse = (code, status = 409) => Object.assign(new Error(code), { status });
const fingerprintOf = def => crypto.createHash('sha256').update(JSON.stringify([def.transport || 'stdio', def.command, def.args, def.env, def.cwd, def.url, def.tokenEnv])).digest('hex');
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
const commandOf = args => [args.command, ...(Array.isArray(args.args) ? args.args : []), args.input].map(v => String(v ?? '')).join(' ');
/** JACO's own tools are known (git_checkout buys nothing), so here it is the command, the button or the page that counts. */
function spends(server, tool, args) {
  const type = server === 'shell' ? 'shell' : server === 'remote' ? 'desktop-action' : /click/.test(tool) ? 'browser-click' : /type/.test(tool) ? 'browser-type' : /press/.test(tool) ? 'key-press' : '';
  const data = server === 'shell' ? { command: commandOf(args) } : server === 'remote' ? { name: JSON.stringify(args.action ?? '') } : { name: args.name, text: args.text, selector: args.selector, expect: args.expect };
  return outgoingSpendCheck({ type, data }, { observation: { url: args.expectedUrl } }) !== null;
}
/** Cut to the size the text has in JSON, where a quote or a line break takes two characters. */
function cut(text, max) {
  let short = text;
  for (let size = JSON.stringify(short).length; size > max; size = JSON.stringify(short).length) short = short.slice(0, Math.floor(short.length * max / size * 0.98));
  return short === text ? text : short + '\n[cut: the answer was longer]';
}

/**
 * @param {{host:any, file:string, canRead?:()=>boolean, canChange?:()=>boolean}} options the operator's switches for
 *   MCP reads and MCP changes
 */
export function createLinkConnections({ host, file, canRead = () => true, canChange = () => true, startMs = START_MS, waitMs = WAIT_MS }) {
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
      if (id === COMPUTER) { if (['read', 'full'].includes(share?.access)) next[id] = { access: share.access, fingerprint: COMPUTER }; continue; }
      const def = Object.hasOwn(definitions, id) ? definitions[id] : null;
      if (!def || def.validationError) continue;
      if (share?.fingerprint !== fingerprintOf(def)) next[id] = { access: 'off', fingerprint: 'changed' };
      else next[id] = { access: share.access === 'full' && def.agentAccess === 'write' ? 'full' : share.access === 'off' ? 'off' : 'read', fingerprint: share.fingerprint };
    }
    if (JSON.stringify(next) !== JSON.stringify(shared)) { try { write(next); } catch { /* still applied below; stored at the next read */ } }
    return next;
  };
  host.onConfigChange = () => { current(host.servers()); };
  /** JACO's own unchanged servers for this computer. They follow the one choice "computer" and each server's agent access. */
  const computerRows = (status, access) => status.filter(s => COMPUTER_SERVERS.has(s.id) && s.original === true).map(s => {
    const changeable = s.agentAccess === 'write';
    return { id: s.id, name: String(s.name || s.id).slice(0, 80), role: String(s.role || '').slice(0, 300), status: s.status, computer: true,
      available: s.agentAccess !== 'off', changeable, access: access === 'full' && !changeable ? 'read' : access || 'off', tools: s.tools };
  });
  /** One row per connection that can be shared. A share counts only for the exact server the operator saw. */
  const rows = () => {
    const definitions = host.servers(), shared = current(definitions), status = host.status();
    return [...computerRows(status, Object.hasOwn(shared, COMPUTER) ? shared[COMPUTER].access : 'off'), ...status.filter(s => definitions[s.id] && !definitions[s.id].validationError && !worksHere(s.id, definitions[s.id]) && (!s.builtIn || SHAREABLE_BUILT_IN.has(s.id)))
      .map(s => {
        const fingerprint = fingerprintOf(definitions[s.id]), share = Object.hasOwn(shared, s.id) ? shared[s.id] : null;
        const chosen = share?.fingerprint === fingerprint && ['read', 'full'].includes(share.access) ? share.access : 'off';
        const changeable = s.agentAccess === 'write';
        return { id: s.id, name: String(s.name || s.id).slice(0, 80), role: String(s.role || '').slice(0, 300), status: s.status, command: s.command, fingerprint,
          available: s.agentAccess !== 'off', changeable, access: chosen === 'full' && !changeable ? 'read' : chosen, changed: Boolean(share) && share.fingerprint !== fingerprint, tools: s.tools };
      })];
  };
  const choices = () => {
    const all = rows(), own = all.filter(r => r.computer && r.available), access = read()[COMPUTER]?.access;
    const computer = { id: COMPUTER, name: 'This computer', role: 'Files, terminal, git and browser', command: own.map(r => r.name).join(', '), fingerprint: COMPUTER,
      available: own.length > 0, changeable: own.some(r => r.changeable), access: ['read', 'full'].includes(access) ? access : 'off', changed: false };
    return [...(own.length || computer.access !== 'off' ? [computer] : []), ...all.filter(r => !r.computer).map(({ tools, ...row }) => row)];
  };
  const open = (id, change = false) => {
    if (!canRead()) throw refuse('TASK_TURNED_OFF_BY_OPERATOR:mcp-call');
    if (change && !canChange()) throw refuse('TASK_TURNED_OFF_BY_OPERATOR:mcp-write');
    const row = rows().find(r => r.id === id);
    if (!row || row.access === 'off' || !row.available) throw refuse('CONNECTION_NOT_SHARED', 403);
    if (change && row.access !== 'full') throw refuse('CONNECTION_IS_READ_ONLY', 403);
    return row;
  };
  const offered = row => row.tools.filter(t => t.agentAllowed && (t.readOnly || (row.access === 'full' && canChange())) && (row.computer || !pays(t.name, t.readOnly)));
  // The host's message can hold paths or provider detail; only its code leaves the computer.
  const codeOf = error => /^[A-Z][A-Z0-9_]{2,80}/.exec(String(error?.message || ''))?.[0];
  const start = async id => {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('START_SLOW')), startMs); });
    try { await Promise.race([host.start(id), late]); } catch { throw refuse('CONNECTION_NOT_READY', 503); } finally { clearTimeout(timer); }
  };

  function answerOf(id, tool, result) {
    const images = [];
    let left = MAX_IMAGE;
    const parts = (Array.isArray(result?.content) ? result.content : []).map(b => {
      if (b?.type === 'image' && typeof b.data === 'string' && /^image\/(?:png|jpeg|webp)$/.test(b.mimeType || '') && b.data.length > 0 && b.data.length <= left) {
        left -= b.data.length; images.push({ data: b.data, mimeType: b.mimeType });
        return '';
      }
      return b?.type === 'text' ? String(b.text ?? '') : typeof b?.resource?.text === 'string' ? b.resource.text : b?.type === 'resource_link' ? String(b.uri || '') : `[${String(b?.type || 'content').slice(0, 40)} not shown]`;
    });
    let text = parts.filter(Boolean).join('\n');
    if (!text && !images.length && result?.structuredContent !== undefined) text = JSON.stringify(result.structuredContent);
    return { connection: id, tool, isError: result?.isError === true, text: cut(text, Math.min(MAX_TEXT, MAX_ANSWER - (MAX_IMAGE - left))), ...(images.length ? { images } : {}) };
  }
  async function prepare(id, tool, args, change) {
    const row = open(id, change);
    if (typeof tool !== 'string' || !tool || tool.length > 128) throw refuse('TOOL_INVALID', 400);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw refuse('ARGUMENTS_INVALID', 400);
    // Full access to the computer is the operator's own reach; JACO's servers keep only JACO's keys and settings back.
    if (!(row.computer && row.access === 'full') && namesPrivatePath(args)) throw refuse('PRIVATE_PATH', 403);
    if (!row.computer && pays(tool, !change, args)) throw refuse('PAYMENT_NEEDS_OPERATOR', 403);
    // A start can take minutes; the operator may have turned the share off meanwhile.
    try { await start(id); } catch (error) { throw change ? refuse(error.message, 409) : error; } // 409: nothing was sent
    return open(id, change);
  }
  async function execute(row, tool, args, change) {
    const id = row.id;
    let result;
    try {
      if (row.computer) {
        // The same way Aura's own calls go: commands show in a terminal window, the browser acts on the page it shows.
        const known = row.tools.find(t => t.name === tool);
        if (TERMINAL_TOOLS.has(tool) && args.terminal === undefined) args = { cwd: '.', ...args, terminal: 'Assistant' }; // always from the project folder, not where an earlier command was
        if (known?.inputSchema?.properties?.compact) args = { ...args, compact: true };
        result = await callAuraMcpTool(host, { server: id, tool, args, mode: change ? 'write' : 'read', timeoutMs: RUN_MS, fullAccess: row.access === 'full',
          guard: sent => { if (spends(id, tool, sent)) throw refuse('PAYMENT_NEEDS_OPERATOR', 403); } });
      } else result = await host.call(id, tool, args, { actor: 'agent', readOnly: !change, timeoutMs: RUN_MS });
    } catch (error) {
      const sent = error?.preDispatch !== true && (error?.dispatchState !== 'NOT_DISPATCHED' || error.handedToServer === true);
      const code = codeOf(error) === 'MCP_TOOL_WRITE_MODE_REQUIRED' ? 'MCP_TOOL_NOT_READ_ONLY' : codeOf(error);
      if (!change || !sent) throw refuse(code || 'CONNECTION_CALL_REFUSED', 409);
      // "Invalid params" usually means wrong arguments, but some servers also answer it after the tool has run.
      throw refuse(error?.dispatchState === 'NOT_DISPATCHED' ? 'SERVER_REFUSED' : 'OUTCOME_UNKNOWN', 503);
    }
    // Turned off while it ran: the answer stays here.
    try { open(id, change); } catch (error) {
      if (!change) throw error;
      const isError = result?.isError === true;
      return { connection: id, tool, isError, text: `[The tool ${isError ? 'reported an error' : 'ran'}. Sharing was turned off meanwhile, so its answer is not shown.]` };
    }
    return answerOf(id, tool, result);
  }

  const jobs = new Map();
  /** The outcome within the time left, or null while it still runs. */
  async function within(outcome, ms) {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(() => resolve(null), Math.max(ms, 0)); });
    try { return await Promise.race([outcome, late]); } finally { clearTimeout(timer); }
  }
  const finish = ({ value, error }) => { if (error) throw error; return value; };
  const runningAnswer = (key, job) => ({ connection: job.connection, tool: job.tool, running: true, job: key, isError: false, text: '' });
  async function run(id, tool, args, change) {
    const began = Date.now(), row = await prepare(id, tool, args, change);
    const job = { connection: id, tool, change, doneAt: 0 };
    job.outcome = execute(row, tool, args, change).then(value => ({ value }), error => ({ error })).finally(() => { job.doneAt = Date.now(); });
    const done = await within(job.outcome, waitMs - (Date.now() - began));
    if (done) return finish(done);
    for (const [key, old] of jobs) if (old.doneAt && (jobs.size >= MAX_JOBS || Date.now() - old.doneAt > KEEP_JOB_MS)) jobs.delete(key);
    const key = crypto.randomUUID();
    jobs.set(key, job);
    return runningAnswer(key, job);
  }
  return {
    /** For the operator's own screen on this computer. */
    choices,
    /** fingerprint: the server the operator saw. Turning a share off never needs it. */
    setShared(id, access, fingerprint) {
      if (!SHARE_ACCESS.includes(access)) throw refuse('SHARE_ACCESS_INVALID', 400);
      const row = choices().find(r => r.id === id), next = read();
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
    call: (id, tool, args = {}) => run(id, tool, args, false),
    /** Any tool of a connection with full access. A 4xx refusal means nothing was sent; 503 means nobody knows. */
    change: (id, tool, args = {}) => run(id, tool, args, true),
    /** The result of a call that was still running. Only who started it knows the job id. */
    async result(key) {
      const job = jobs.get(String(key));
      if (!job) throw refuse('JOB_NOT_FOUND', 410);
      open(job.connection);
      const done = await within(job.outcome, waitMs);
      if (!done) return runningAnswer(String(key), job);
      open(job.connection);
      return { ...finish(done), change: job.change };
    },
  };
}
