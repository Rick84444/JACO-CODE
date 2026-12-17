// The system connects what it can reach by itself, and keeps doing it. Every cycle:
//   providers  known local endpoints and providers whose key is already configured are probed; a chat model is
//              adopted only when the operator chose none
//   tools      every MCP server that is not switched off and not waiting for a missing credential is started; one
//              that stopped or crashed is started again, with a growing pause between attempts. One stopped for being
//              idle (status IDLE) is left alone: its next call starts it
// No key guessing, account creation, downloads or purchases (JACO Connect does those, on request). Listing models
// is not a tool-capability test. What cannot be fixed here is reported with what the operator can do about it.
const RETRY_FROM_MS = 30_000, RETRY_MAX_MS = 10 * 60_000, START_CONCURRENCY = 3;

// What the operator can do about a start failure, from the error text alone.
export function remedyFor(error = '') {
  const e = String(error);
  if (/ENOENT.*uvx|uvx.*ENOENT|spawn uvx/i.test(e)) return 'uvx is missing: install uv (Termux: pkg install uv, Windows: winget install astral-sh.uv).';
  if (/ENOENT.*npx|npx.*ENOENT|spawn npx/i.test(e)) return 'npx is missing: install Node.js with npm.';
  if (/MCP_ONE_SHOT_NOT_MCP_SERVER|NO_MCP_HANDSHAKE/i.test(e)) return 'The configured program is not an MCP server. Remove this server entry; run one-shot jobs through a mission instead.';
  if (/ENTRYPOINT_NOT_FOUND/i.test(e)) return 'The MCP server entrypoint could not be loaded. Check the configured script path, cwd and installed dependencies.';
  if (/MCP_TRANSPORT_DNS/i.test(e)) return 'Cannot resolve the MCP server address. Check DNS and network connectivity.';
  if (/MCP_TRANSPORT_UNREACHABLE/i.test(e)) return 'The MCP endpoint is unreachable. Check its running process, URL and network connection.';
  if (/MCP_TRANSPORT_TLS/i.test(e)) return 'The MCP endpoint failed TLS verification. Repair the certificate or endpoint configuration.';
  if (/MCP_TRANSPORT_TIMEOUT/i.test(e)) return 'The MCP endpoint timed out. Check server health and retry when available.';
  if (/ENOENT/i.test(e)) return 'The program the server should start was not found. Check the command in the tool settings.';
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|fetch failed|network|offline/i.test(e)) return 'No network connection right now. Retrying automatically.';
  if (/MCP_TIMEOUT|timed out/i.test(e)) return 'The server did not respond in time. Retrying automatically.';
  if (/HTTPS_URL_REQUIRED|CONFIGURATION_INVALID|TOKEN_ENV/i.test(e)) return 'The server configuration is invalid. Fix it in the tool settings.';
  return 'Retrying automatically; check the server log if the error persists.';
}

export function automaticConnections({ registry, mcpHost, env = process.env, now = Date.now, loadCredentials = null, onToolsStarted = (_event) => {} }) {
  let inFlight = null, at = -Infinity, receipt = { observedAt: null, providers: [], tools: [], problems: [], ok: false };
  const retry = new Map(); // id -> { attempts, nextTry, error }
  // One bounded boot attempt; never re-read the Windows vault on a 30-second connection tick.
  let credentialsLoaded = false;
  const autoStart = env.JACO_AUTO_START_TOOLS !== '0';

  async function connectTools() {
    if (!mcpHost || !autoStart) return [];
    const lite = env.JACO_LITE === '1';
    // Include invalid custom definitions in diagnostics even though status() safely reports agentAccess=off.
    // Do not start them or widen their access; make the failure visible instead of silently filtering it.
    const rows = mcpHost.status().filter(s => (s.agentAccess !== 'off' || (s.status === 'FAILED' && Boolean(s.error))) && (!lite || ['editor','shell','browser'].includes(s.id) || (s.id === 'remote' && s.builtIn === true)));
    const out = [], todo = [];
    for (const s of rows) {
      // Off is an operator boundary, including failed configurations.
      if (s.agentAccess === 'off') { retry.delete(s.id); out.push({id:s.id,state:'INVALID',tools:[],remedy:'Disabled server; inspect its configuration in Integrations.'}); continue; }
      if (s.status === 'READY') { retry.delete(s.id); out.push({ id: s.id, state: 'CONNECTED', tools: s.tools.map(t => t.name) }); continue; }
      // Stopped for being idle, with its verified tools: the next call starts it. Restarting it here would undo that.
      if (s.status === 'IDLE') { retry.delete(s.id); out.push({ id: s.id, state: 'IDLE', tools: s.tools.map(t => t.name) }); continue; }
      if (s.oauthState && s.credentialConfigured === false) {
        retry.delete(s.id);
        const refreshing=s.oauthState==='REFRESHING';
        out.push({id:s.id,state:refreshing?'AUTH_REFRESHING':'AUTH_REQUIRED',tools:[],remedy:refreshing?'Wait for account session renewal.':'Open the provider account sign-in dialog in Integrations to reconnect.'});
        continue;
      }
      if (s.credentialEnv && s.credentialConfigured === false) { out.push({ id: s.id, state: 'NO_KEY', tools: [], remedy: `Add ${s.credentialEnv} (JACO Connect can receive it) and the server connects by itself.` }); continue; }
      if (s.status === 'FAILED' && s.error && /CONFIGURATION_INVALID|HTTPS_URL_REQUIRED|TOKEN_ENV|MCP_ONE_SHOT_NOT_MCP_SERVER|ENTRYPOINT_NOT_FOUND|NO_MCP_HANDSHAKE/.test(s.error)) { out.push({ id: s.id, state: 'INVALID', tools: [], error: s.error, remedy: remedyFor(s.error) }); continue; }
      const r = retry.get(s.id);
      if (r && now() < r.nextTry) { out.push({ id: s.id, state: 'RETRY_LATER', tools: [], error: r.error, attempts: r.attempts, nextTry: new Date(r.nextTry).toISOString(), remedy: remedyFor(r.error) }); continue; }
      todo.push(s);
    }
    const started = [], failed = [];
    for (let i = 0; i < todo.length; i += START_CONCURRENCY) {
      await Promise.all(todo.slice(i, i + START_CONCURRENCY).map(async s => {
        try {
          const listed = await mcpHost.start(s.id);
          retry.delete(s.id); started.push(s.id);
          out.push({ id: s.id, state: 'CONNECTED', tools: listed.map(t => t.name) });
        } catch (error) {
          const text = String(error?.message || error).split('\n')[0].slice(0, 200);
          const attempts = (retry.get(s.id)?.attempts || 0) + 1;
          retry.set(s.id, { attempts, error: text, nextTry: now() + Math.min(RETRY_MAX_MS, RETRY_FROM_MS * 2 ** (attempts - 1)) });
          failed.push({ id: s.id, error: text });
          out.push({ id: s.id, state: 'UNREACHABLE', tools: [], error: text, attempts, remedy: remedyFor(text) });
        }
      }));
    }
    if (started.length || failed.length) { try { onToolsStarted({ started, failed }); } catch {} }
    return out;
  }

  async function run() {
    if (!credentialsLoaded) {
      credentialsLoaded = true;
      if (typeof loadCredentials === 'function') {
        try { await loadCredentials(); } catch { /* connection discovery continues without vault */ }
      }
    }
    registry.ensureDefaults({ refreshExisting: false });
    for (const [id, baseUrl] of [['litert', env.JACO_LITERT_URL || 'http://127.0.0.1:9379/v1'], ['llamacpp', env.JACO_LLAMACPP_URL || 'http://127.0.0.1:9380/v1']]) {
      if (!registry.providers.has(id)) registry.register({ id, baseUrl, defaultModel: '' });
    }
    const [providers, toolResult] = await Promise.all([
      Promise.all(registry.list().map(async p => {
        try {
        const host = new URL(p.baseUrl).hostname;
        const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
        if (!local && !p.credentialConfigured && p.apiKeyEnv) return { id: p.id, state: 'NO_KEY' };
        const result = await registry.probe(p.id, { maxAgeMs: env.JACO_AURA_LEAN === '1' ? 60_000 : 0 });
        const models = (result.models || []).filter(m => !/embed|rerank|whisper|tts|image|moderation/i.test(m));
        // Keep an explicit operator choice; automatic defaults are adopted only when no model was chosen.
        if (result.ok && models.length && !p.defaultModel) registry.register({ ...p, defaultModel: models[0] });
        return { id: p.id, state: result.ok ? (models.length ? 'MODELS_AVAILABLE' : 'NO_CHAT_MODELS') : 'UNREACHABLE', models, toolCapability: 'UNTESTED' };
        } catch { // One broken provider must not cancel the MCP activation receipt.
          return {id:p.id,state:'UNREACHABLE',models:[],toolCapability:'UNTESTED',reason:'PROBE_FAILED'};
        }
      })),
      connectTools().then(tools=>({tools,error:null}),()=>({tools:[],error:'MCP_DISCOVERY_FAILED'})),
    ]);
    const tools=toolResult.tools;
    const problems = tools.filter(t => ['UNREACHABLE', 'RETRY_LATER', 'INVALID'].includes(t.state)).map(t => ({ kind: 'tool', id: t.id, state: t.state, error: t.error, remedy: t.remedy }));
    if(toolResult.error) problems.push({kind:'tool',id:'mcp-host',state:'UNREACHABLE',error:toolResult.error,remedy:'Inspect MCP host status; retry on the next connection cycle.'});
    receipt = { observedAt: new Date(now()).toISOString(), providers, tools, problems, ok: problems.length === 0 && providers.some(p => p.state === 'MODELS_AVAILABLE') };
    at = now();
    return receipt;
  }
  return {
    snapshot: () => receipt,
    refresh: ({ force = false } = {}) => {
      if (inFlight) return inFlight;
      if (!force && now() - at < 30000) return Promise.resolve(receipt);
      inFlight = run().finally(() => { inFlight = null; }); return inFlight;
    },
  };
}
