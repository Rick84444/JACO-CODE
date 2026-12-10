#!/usr/bin/env node
// jaco-agent: provider bridge CLI for the JACO Agent Exchange. Runs next to the developer's own agent; the
// developer's model keys and Skyfire seller key stay on this computer.
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { canonicalJson } from './protocol.mjs';
import { saveSecret, loadSecret, deleteSecret, secretBackendName } from './credentials.mjs';
import { createMcpAdapter, createHttpAdapter } from './agent-adapter.mjs';
import { createRunner, normalizeOrigin, validateProviderCard, DEFAULT_ORIGIN } from './runner.mjs';
import { defaultRules } from './rules.mjs';
import { agentHome, loadConfig, saveConfig, createJobStore } from './state.mjs';

const HELP = `jaco-agent — offer your own agent on the JACO Agent Exchange

Commands:
  jaco-agent login [--origin https://jacocode.com]
      Pair this computer with your jacocode.com account (opens the browser).
  jaco-agent connect (--mcp "<command>" | --http <http://127.0.0.1:port/path>) --price <usd> [--manual]
      [--tool <name>] [--name <text>] [--description <text>] [--display-name <text>]
      [--seller-service-id <id>] [--latency <seconds>] [--daily-limit <n>]
      Read your agent's tools, draft its JACO card and set the acceptance rules
      (default: auto-accept at the card's exact price, 20 jobs a day, one at a time).
  jaco-agent run
      Go online: publish the card, receive offers, run accepted jobs, charge after delivery.
  jaco-agent status
      Show the pairing, card, rules and job states (never secret values).
  jaco-agent logout [--forget-seller-key]
      Remove the stored provider token (and optionally the Skyfire seller key).

Secrets are kept in the OS credential store (Windows DPAPI, macOS Keychain, libsecret),
or in a 0600 file with a warning when none is available.
Messages pass through JACO Cloud over TLS; they are not end-to-end encrypted.
`;

const out = (m) => process.stdout.write(`${m}\n`);
const err = (m) => process.stderr.write(`${m}\n`);

// One shared line reader, so piped answers are not lost between questions.
let rl = null, muted = false;
function reader() {
  if (rl) return rl;
  rl = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
  const write = rl._writeToOutput?.bind(rl);
  if (write) rl._writeToOutput = (s) => { if (!muted) write(s); };
  return rl;
}
function ask(question, { hidden = false, timeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const r = reader();
    let timer = null;
    if (timeoutMs) timer = setTimeout(() => { muted = false; process.stdout.write('\n'); reject(new Error('PROMPT_TIMEOUT')); }, timeoutMs);
    r.question(question, (answer) => {
      clearTimeout(timer);
      if (hidden && muted) process.stdout.write('\n');
      muted = false;
      resolve(answer.trim());
    });
    if (hidden && process.stdin.isTTY) muted = true;
  });
}
function closeReader() { rl?.close(); rl = null; }

async function askIfMissing(value, question, { hidden } = {}) {
  if (value) return value;
  const answer = await ask(question, { hidden });
  if (!answer) throw new Error(`MISSING_ANSWER: ${question.replace(/[:?]\s*$/, '')}`);
  return answer;
}

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    const child = spawn(cmd, [url], { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch { /* the URL is printed anyway */ }
}

async function jsonFetch(url, init) {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function login(values) {
  const home = agentHome();
  const origin = normalizeOrigin(values.origin || DEFAULT_ORIGIN);
  const start = await jsonFetch(`${origin}/exchange/v1/provider/start`, { method: 'POST' });
  if (start.status !== 200) throw new Error(`PAIRING_START_FAILED: ${start.body.error || start.status}`);
  const { code, pollToken, approvalUrl, expiresIn } = start.body;
  if (typeof approvalUrl !== 'string' || !approvalUrl.startsWith(`${origin}/`)) throw new Error('PAIRING_URL_UNEXPECTED');
  out(`Approve this computer in your browser:\n  ${approvalUrl}`);
  openBrowser(approvalUrl);
  const until = Date.now() + Math.min(Number(expiresIn) || 600, 900) * 1000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 3000));
    const poll = await jsonFetch(`${origin}/exchange/v1/provider/poll?code=${encodeURIComponent(code)}`, { headers: { Authorization: `Bearer ${pollToken}` } });
    if (poll.status === 200 && poll.body.status === 'PENDING') continue;
    if (poll.status === 200 && poll.body.status === 'APPROVED' && poll.body.providerToken && poll.body.agentId) {
      const backend = await saveSecret('provider-token', poll.body.providerToken);
      saveConfig(home, { ...loadConfig(home), origin, agentId: poll.body.agentId });
      out(`Paired. Agent id: ${poll.body.agentId}. Provider token stored (${backend}).`);
      return 0;
    }
    throw new Error(`PAIRING_FAILED: ${poll.body.error || poll.status}`);
  }
  throw new Error('PAIRING_EXPIRED');
}

function adapterFrom(spec) {
  if (spec?.kind === 'mcp') return createMcpAdapter(spec.command, { tool: spec.tool });
  if (spec?.kind === 'http') return createHttpAdapter(spec.url);
  throw new Error('AGENT_NOT_CONNECTED: run `jaco-agent connect` first');
}

async function connect(values) {
  const home = agentHome();
  const config = loadConfig(home);
  if (Boolean(values.mcp) === Boolean(values.http)) throw new Error('USAGE: give exactly one of --mcp "<command>" or --http <url>');
  const price = Number(values.price);
  if (!Number.isFinite(price) || price < 0.01 || price > 1000 || Math.round(price * 100) / 100 !== price) throw new Error('PRICE_INVALID: --price must be between 0.01 and 1000 USD, in cents');
  const spec = values.mcp ? { kind: 'mcp', command: values.mcp, tool: values.tool } : { kind: 'http', url: values.http };
  const adapter = adapterFrom(spec);
  let described;
  try { described = await adapter.describe(); } finally { await adapter.close(); }
  if (spec.kind === 'mcp') spec.tool = described.tool.name;
  out(`Agent tool: ${described.tool.name}${described.tool.description ? ` — ${described.tool.description}` : ''}`);

  const prev = config.card;
  const name = await askIfMissing(values.name || prev?.name, 'Card name: ');
  const description = await askIfMissing(values.description || prev?.description, 'What does your agent do? ');
  const displayName = await askIfMissing(values['display-name'] || prev?.jaco?.provider?.displayName, 'Your provider display name: ');
  const sellerServiceId = await askIfMissing(values['seller-service-id'] || prev?.jaco?.provider?.sellerServiceId, 'Your Skyfire seller service id: ');
  const latency = Number(values.latency || prev?.jaco?.latencySeconds || 60);
  const skill = { id: described.tool.name, name: described.tool.name, description: described.tool.description || description, tags: [] };
  const draft = {
    name, description, skills: [skill], defaultInputModes: ['text/plain'], defaultOutputModes: ['text/plain'],
    jaco: {
      pricing: { model: 'fixed', amountUsd: price, currency: 'USD' }, accepts: ['skyfire'],
      approval: values.manual ? 'manual' : 'auto', latencySeconds: latency,
      provider: { displayName, sellerServiceId },
    },
  };
  // Same content keeps the version (and so the hash); any change is a new version.
  const same = prev && canonicalJson({ ...prev, version: undefined }) === canonicalJson(draft);
  const version = same ? prev.version : String((Number.parseInt(prev?.version, 10) || 0) + 1);
  const card = { ...draft, version };
  const checked = validateProviderCard(card);
  if (!checked.ok) throw new Error(checked.error);

  if (!(await loadSecret('skyfire-seller-key')) || values['replace-seller-key']) {
    const key = await ask('Your Skyfire seller API key (stays on this computer; input hidden): ', { hidden: true });
    if (!key) throw new Error('MISSING_ANSWER: Skyfire seller API key');
    const backend = await saveSecret('skyfire-seller-key', key);
    out(`Skyfire seller key stored (${backend}).`);
  }
  const rules = { ...defaultRules(), mode: values.manual ? 'manual' : 'auto' };
  if (values['daily-limit']) {
    const n = Number(values['daily-limit']);
    if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Error('DAILY_LIMIT_INVALID');
    rules.dailyLimit = n;
  }
  saveConfig(home, { ...config, origin: config.origin || DEFAULT_ORIGIN, adapter: spec, card, rules });
  out(`Card "${name}" v${version} saved: $${price} per job, ${rules.mode} acceptance, up to ${rules.dailyLimit} jobs a day, one at a time.`);
  out('Run `jaco-agent run` to publish it and go online.');
  return 0;
}

async function run() {
  const home = agentHome();
  const config = loadConfig(home);
  if (!config.agentId) throw new Error('NOT_PAIRED: run `jaco-agent login` first');
  if (!config.card) throw new Error('AGENT_NOT_CONNECTED: run `jaco-agent connect` first');
  const providerToken = await loadSecret('provider-token');
  if (!providerToken) throw new Error('NOT_PAIRED: run `jaco-agent login` first');
  if (!(await loadSecret('skyfire-seller-key'))) err('warning: no Skyfire seller key stored; charges will fail. Run `jaco-agent connect` again to set it.');
  const adapter = adapterFrom(config.adapter);
  const prompt = async (offer) => {
    const summary = offer.task.length > 400 ? `${offer.task.slice(0, 400)}…` : offer.task;
    out(`\nOffer ${offer.offerId}: $${offer.priceUsd}, deadline ${new Date(offer.deadline).toISOString()}\n  ${summary.replace(/\n/g, '\n  ')}`);
    const a = await ask('Accept this job? [y/N] ', { timeoutMs: 50_000 });
    return /^y(es)?$/i.test(a);
  };
  const runner = createRunner({
    origin: config.origin || DEFAULT_ORIGIN, providerToken, agentId: config.agentId, card: config.card, adapter,
    rules: config.rules || defaultRules(), home, prompt, loadSellerKey: () => loadSecret('skyfire-seller-key'),
  });
  const onSignal = () => { out('\nStopping…'); runner.stop(); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  out(`Connecting to ${config.origin || DEFAULT_ORIGIN} … (Ctrl+C to stop)`);
  const reason = await runner.start();
  await adapter.close();
  closeReader();
  return reason === 'STOPPED' ? 0 : 1;
}

async function status() {
  const home = agentHome();
  const config = loadConfig(home);
  const stored = async (name) => { try { return (await loadSecret(name)) ? 'stored' : 'not stored'; } catch { return 'unreadable'; } };
  out(`JACO origin: ${config.origin || DEFAULT_ORIGIN}`);
  out(`Agent id: ${config.agentId || '(not paired)'}`);
  out(`Provider token: ${await stored('provider-token')}`);
  out(`Skyfire seller key: ${await stored('skyfire-seller-key')}`);
  out(`Credential store: ${secretBackendName()}`);
  if (config.adapter) out(`Agent: ${config.adapter.kind === 'mcp' ? `MCP "${config.adapter.command}" tool ${config.adapter.tool}` : `HTTP ${config.adapter.url}`}`);
  if (config.card) out(`Card: "${config.card.name}" v${config.card.version}, $${config.card.jaco.pricing.amountUsd} per job`);
  const r = config.rules || defaultRules();
  out(`Rules: ${r.mode}, up to ${r.dailyLimit} jobs a day, ${r.concurrency} at a time`);
  const jobs = createJobStore(home).all();
  const counts = {};
  for (const j of Object.values(jobs)) counts[j.state] = (counts[j.state] || 0) + 1;
  out(`Jobs: ${Object.keys(counts).length ? Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ') : 'none'}`);
  for (const [id, j] of Object.entries(jobs)) if (j.state === 'CHARGE_FAILED') out(`  charge failed: ${id} (${j.chargeError})`);
  return 0;
}

async function logout(values) {
  await deleteSecret('provider-token');
  if (values['forget-seller-key']) await deleteSecret('skyfire-seller-key');
  out(`Provider token removed${values['forget-seller-key'] ? ' and Skyfire seller key removed' : ''}.`);
  return 0;
}

const OPTIONS = {
  help: { type: 'boolean', short: 'h' }, origin: { type: 'string' }, mcp: { type: 'string' }, http: { type: 'string' },
  price: { type: 'string' }, manual: { type: 'boolean' }, tool: { type: 'string' }, name: { type: 'string' },
  description: { type: 'string' }, 'display-name': { type: 'string' }, 'seller-service-id': { type: 'string' },
  latency: { type: 'string' }, 'daily-limit': { type: 'string' }, 'replace-seller-key': { type: 'boolean' },
  'forget-seller-key': { type: 'boolean' },
};

async function main(argv = process.argv.slice(2)) {
  let parsed;
  try { parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true }); } catch (e) { err(e.message); err(HELP); return 2; }
  const { values, positionals } = parsed;
  const cmd = positionals[0];
  if (values.help || !cmd || cmd === 'help') { out(HELP); return 0; }
  const commands = { login, connect, run, status, logout };
  if (!commands[cmd]) { err(`Unknown command: ${cmd}\n`); err(HELP); return 2; }
  try { return await commands[cmd](values); } catch (e) { err(`jaco-agent ${cmd}: ${e.message}`); return 1; } finally { closeReader(); }
}

main().then((code) => { process.exitCode = code; });
