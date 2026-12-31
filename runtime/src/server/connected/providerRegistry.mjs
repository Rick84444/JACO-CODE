// Provider IDs are shared across Aura's registry and Continuum cost reservations.
// Never let a model be selectable but impossible to reserve due to different syntax.
export const validProviderId = value => /^[a-z0-9][a-z0-9._-]{1,63}$/.test(String(value || ''));

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { credential } from '../../../../agents/lib/secret-store.mjs';
import { withLocalOllamaContext } from '../../../../agents/lib/ollama-native.mjs';
import { CATALOG, catalogProvider, modelListHeaders, keyRefused } from './providerCatalog.mjs';
import { readProviderModels } from './providerModelList.mjs';
import { BRAINS, brainStatus, complete as cliComplete } from './cliBrains.mjs';

const sha = value => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const trimSlash = value => String(value || '').replace(/\/+$/, '');
const asV1 = value => /\/v1$/i.test(trimSlash(value)) ? trimSlash(value) : `${trimSlash(value)}/v1`;

// A model on this computer needs far longer than a cloud model, most of all on a computer with no graphics
// card (2026-11-08: Gemma 3 4B needed about 20 s for one word on the operator's processor-only machine).
export function providerCallTimeoutMs(p, { foregroundGeminiDeadlineAt = null, now = Date.now } = {}) {
  let local = false;
  try { local = /^(localhost|127\.|\[?::1)/.test(new URL(p.baseUrl).hostname); } catch { /* an invalid address is not local */ }
  const ms = Number(process.env.JACO_LOCAL_INFERENCE_TIMEOUT_MS);
  const normal = local ? (Number.isFinite(ms) && ms >= 5000 ? ms : 150_000) : 60_000;
  if (!Number.isFinite(foregroundGeminiDeadlineAt)) return normal;
  const left = Math.floor(foregroundGeminiDeadlineAt - now() - 1_000);
  if (left < 3_000) throw Object.assign(Error('AURA_CHAT_BUDGET_SPENT'), { preDispatch: true });
  return Math.min(p.id === 'gemini' && !local ? 180_000 : normal, left);
}

export class ProviderRegistry {
  // `cli` is for tests only: { spawnImpl, home } replace the real vendor CLIs.
  constructor(workspaceRoot, env = process.env, { cli = {} } = {}) {
    this.workspaceRoot = workspaceRoot;
    this.env = env;
    this.cli = cli;
    this.stateDir = path.join(workspaceRoot, '.jaco', 'runtime');
    this.file = path.join(this.stateDir, 'providers.json');
    fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
    this.providers = new Map();
    // Deduplicate overlapping /v1/models probes and bound idle polling on Android.
    this.probeCache = new Map();
    this.probeInFlight = new Map();
    this.load();
    this.ensureDefaults();
  }

  load() {
    if (!fs.existsSync(this.file)) return;
    try { for (const p of JSON.parse(fs.readFileSync(this.file, 'utf8'))) this.providers.set(p.id, p); } catch {}
  }
  save() { fs.writeFileSync(this.file, JSON.stringify([...this.providers.values()], null, 2), { mode: 0o600 }); }

  ensureDefaults({ refreshExisting = true } = {}) {
    const defs = [
      ...(this.env.JACO_LITERT_URL ? [{
        id: 'litert',
        kind: 'openai-compatible',
        baseUrl: asV1(this.env.JACO_LITERT_URL),
        apiKeyEnv: null,
        // The model is an operator-selected registry ID, never a built-in filename.
        defaultModel: String(this.env.JACO_LITERT_MODEL || '').trim(),
      }] : []),
      ...(this.env.JACO_LLAMACPP_URL ? [{
        id: 'llamacpp',
        kind: 'openai-compatible',
        baseUrl: asV1(this.env.JACO_LLAMACPP_URL || 'http://127.0.0.1:9380/v1'),
        apiKeyEnv: null,
        defaultModel: String(this.env.JACO_LLAMACPP_MODEL_ALIAS || this.env.JACO_LLAMACPP_MODEL_ID || this.env.JACO_LLAMACPP_MODEL || '').split(/[\\/]/).pop() || '',
      }] : []),
      { id: 'ollama', kind: 'openai-compatible', baseUrl: asV1(this.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434/v1'), apiKeyEnv: 'OLLAMA_API_KEY', defaultModel: this.env.OLLAMA_MODEL || 'qwen2.5-coder:1.5b' },
      { id: 'lmstudio', kind: 'openai-compatible', baseUrl: this.env.LMSTUDIO_BASE_URL || 'http://127.0.0.1:1234/v1', apiKeyEnv: 'LMSTUDIO_API_KEY', defaultModel: this.env.LMSTUDIO_MODEL || 'local-model' },
      ...(this.env.NOVA_LLM_ENDPOINT ? [{ id: 'nova', kind: 'openai-compatible', baseUrl: trimSlash(this.env.NOVA_LLM_ENDPOINT) + (this.env.NOVA_LLM_ENDPOINT.endsWith('/v1') ? '' : '/v1'), apiKeyEnv: 'NOVA_LLM_TOKEN', defaultModel: this.env.NOVA_LLM_MODEL || 'local-model' }] : []),
      ...(this.env.HUGGINGFACE_INFERENCE_BASE_URL ? [{ id: 'huggingface', kind: 'openai-compatible', baseUrl: trimSlash(this.env.HUGGINGFACE_INFERENCE_BASE_URL), apiKeyEnv: 'HUGGINGFACE_TOKEN', defaultModel: this.env.HUGGINGFACE_MODEL || '' }] : []),
      // Cloud services from the catalog (providerCatalog.mjs) whose key exists, in the environment or in JACO's
      // encrypted store: a key that is saved becomes a provider, nothing is listed per service here.
      ...CATALOG.filter(c => credential(c.apiKeyEnv, { env: this.env })).map(c => catalogProvider(c, this.env)),
    ];
    let changed = false;
    for (const p of defs) {
      const current = this.providers.get(p.id);
      if (!current) { this.providers.set(p.id, p); changed = true; continue; }
      const explicitEnv = {
        litert: this.env.JACO_LITERT_URL || this.env.JACO_LITERT_MODEL,
        llamacpp: this.env.JACO_LLAMACPP_URL || this.env.JACO_LLAMACPP_MODEL_ALIAS || this.env.JACO_LLAMACPP_MODEL_ID || this.env.JACO_LLAMACPP_MODEL,
        ollama: this.env.OLLAMA_BASE_URL || this.env.OLLAMA_MODEL,
        lmstudio: this.env.LMSTUDIO_BASE_URL || this.env.LMSTUDIO_MODEL,
        nova: this.env.NOVA_LLM_ENDPOINT || this.env.NOVA_LLM_MODEL,
        huggingface: this.env.HUGGINGFACE_INFERENCE_BASE_URL || this.env.HUGGINGFACE_MODEL,
      }[p.id];
      if (!refreshExisting || (current.createdAt && !explicitEnv)) continue;
      // Uncustomized built-in providers follow the environment on startup. Preserve custom
      // metadata, but do not keep a stale persisted model or endpoint.
      if (current.defaultModel !== p.defaultModel || current.baseUrl !== p.baseUrl || current.apiKeyEnv !== p.apiKeyEnv) {
        this.providers.set(p.id, { ...current, ...p }); changed = true;
      }
    }
    // Defaults are rebuilt from env on every start; a transient Windows lock (EBUSY) must not kill the server.
    if (changed) { try { this.save(); } catch (error) { console.warn(`[ProviderRegistry] defaults not persisted: ${error?.code || error}`); } }
  }

  list() {
    // A CLI-login provider holds no credential in JACO: the vendor CLI owns it, so it never "needs a key".
    return [...this.providers.values()].map(p => ({ ...p, credentialConfigured: p.kind === 'cli-login' ? true : Boolean(this.key(p)) }));
  }

  // A vendor CLI the operator has signed in (cliBrains.mjs) becomes a provider in this same registry.
  registerCliBrain(brainId) {
    const b = BRAINS[brainId]; if (!b) throw new Error('UNKNOWN_BRAIN');
    const provider = { id: b.providerId, kind: 'cli-login', baseUrl: `cli://${b.bin}`, apiKeyEnv: null, defaultModel: b.defaultModel, label: b.label, createdAt: new Date().toISOString() };
    this.providers.set(provider.id, provider);
    this.probeCache.delete(provider.id);
    this.save();
    return { ...provider, credentialConfigured: true };
  }

  async #probeCli(p) {
    const started = Date.now();
    const b = Object.values(BRAINS).find(x => x.providerId === p.id);
    const s = b ? await brainStatus(b.id, { env: this.env, ...this.cli }) : { loggedIn: false };
    return { providerId: p.id, ok: Boolean(s.loggedIn), status: s.loggedIn ? 200 : 401, latencyMs: Date.now() - started,
      responseHash: sha({ id: p.id, loggedIn: Boolean(s.loggedIn) }), observedAt: new Date(started).toISOString(),
      models: s.loggedIn ? [p.defaultModel || 'default'] : [], ...(s.loggedIn ? {} : { error: 'CLI_NOT_SIGNED_IN' }) };
  }

  register(input) {
    const id = String(input?.id || '').trim().toLowerCase();
    if (!validProviderId(id)) throw new Error('INVALID_PROVIDER_ID');
    const baseUrl = trimSlash(input?.baseUrl);
    const u = new URL(baseUrl);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('UNSUPPORTED_PROVIDER_PROTOCOL');
    const provider = {
      id,
      kind: 'openai-compatible',
      baseUrl,
      apiKeyEnv: String(input?.apiKeyEnv || '').trim() || null,
      defaultModel: String(input?.defaultModel || '').trim(),
      createdAt: new Date().toISOString()
    };
    this.providers.set(id, provider);
    this.probeCache.delete(id);
    this.save();
    return { ...provider, credentialConfigured: Boolean(this.key(provider)) };
  }

  // The provider's key: from the environment, else from JACO's encrypted store (agents/lib/secret-store.mjs).
  key(provider) { return provider?.apiKeyEnv ? credential(provider.apiKeyEnv, { env: this.env }) : ''; }

  headers(provider) {
    const headers = { 'content-type': 'application/json', accept: 'application/json' };
    const key = this.key(provider);
    if (key) headers.authorization = `Bearer ${key}`;
    return headers;
  }

  // A single in-flight /models request is shared by independent UI, runtime and
  // planner observers. Only passive discovery uses a TTL; explicit probe() stays
  // fresh by default. Cached observations retain their actual observedAt time.
  async probe(providerId, { maxAgeMs = 0 } = {}) {
    const id = String(providerId);
    const p = this.providers.get(id);
    if (!p) throw new Error('PROVIDER_NOT_FOUND');
    if (p.kind === 'cli-login') return this.#probeCli(p);
    const fingerprint = [p.baseUrl, p.defaultModel, p.apiKeyEnv || ''].join('\u0000');
    const maxAge = Math.max(0, Math.min(300_000, Number(maxAgeMs) || 0));
    const cached = this.probeCache.get(id);
    if (maxAge > 0 && cached?.fingerprint === fingerprint &&
        Date.now() - cached.at >= 0 && Date.now() - cached.at < maxAge) {
      return cached.result;
    }

    const pending = this.probeInFlight.get(id);
    if (pending?.fingerprint === fingerprint) return pending.promise;

    const promise = (async () => {
      const started = Date.now();
      let result;
      try {
        const listed = await readProviderModels(`${trimSlash(p.baseUrl)}/models`, {
          headers: { accept: 'application/json', ...modelListHeaders(p.baseUrl, this.key(p)) }, timeoutMs: 20000,
        });
        result = { providerId:p.id, status:listed.status, latencyMs:Date.now()-started,
          responseHash:listed.responseHash, observedAt:new Date(started).toISOString(),
          ok:listed.complete === true, models:listed.models, keyRefused:listed.refused,
          ...(listed.error ? {error:listed.error} : {}) };
      } catch (error) {
        result = {
          providerId: p.id, ok: false, status: null, latencyMs: Date.now() - started,
          observedAt: new Date(started).toISOString(),
          error: error instanceof Error ? error.message : String(error),
        };
      }
      // Never commit an observation from an obsolete provider endpoint.
      const current = this.providers.get(id);
      if (current && [current.baseUrl, current.defaultModel, current.apiKeyEnv || ''].join('\u0000') === fingerprint) {
        this.probeCache.set(id, { at: started, fingerprint, result });
      }
      return result;
    })();
    this.probeInFlight.set(id, { fingerprint, promise });
    try {
      return await promise;
    } finally {
      if (this.probeInFlight.get(id)?.promise === promise) this.probeInFlight.delete(id);
    }
  }

  // Which providers answer right now (operator 2026-10-09: JACO should sense which are active). A cloud provider
  // that needs a key and has none is "no key", not probed; the rest are asked in parallel for their models.
  async scan({ maxAgeMs = this.env.JACO_AURA_LEAN === '1' ? 60_000 : 0 } = {}) {
    // Keys may have been stored by another agent process since startup.
    this.ensureDefaults();
    return Promise.all(this.list().map(async p => {
      const local = /^(localhost|127\.|\[?::1)/.test(new URL(p.baseUrl).hostname);
      if (p.apiKeyEnv && !p.credentialConfigured && !local) return { id: p.id, active: false, state: 'NO_KEY', baseUrl: p.baseUrl, defaultModel: p.defaultModel, models: 0, modelIds: [], observedAt: null, ms: null, error: null };
      const r = await this.probe(p.id, { maxAgeMs });
      const state = r.ok ? 'ACTIVE' : p.kind === 'cli-login' ? 'NO_KEY' : r.keyRefused || keyRefused(r.status) ? 'KEY_REJECTED' : 'UNREACHABLE';
      return { id: p.id, active: r.ok, state, baseUrl: p.baseUrl, defaultModel: p.defaultModel, models: r.models?.length || 0, modelIds: r.models || [], observedAt: r.observedAt || new Date().toISOString(), ms: r.latencyMs, ...(r.error ? { error:r.error } : {}) };
    }));
  }

  /**
   * @param {{
   *   providerId?: string,
   *   model?: string,
   *   messages?: Array<{ role: string, content: string }>,
   *   temperature?: number,
   *   responseFormat?: any
   * }} [input]
   */
  async chat({ providerId, model, messages, temperature = 0.2, responseFormat = null, maxTokens = null, reasoningEffort = null, foregroundGeminiDeadlineAt = null } = {}) {
    const p = this.providers.get(String(providerId)); if (!p) throw new Error('PROVIDER_NOT_FOUND');
    const selectedModel = String(model || p.defaultModel || '').trim();
    if (!selectedModel) throw new Error('PROVIDER_MODEL_REQUIRED');
    if (!Array.isArray(messages) || messages.length === 0) throw new Error('MESSAGES_REQUIRED');
    if (p.kind === 'cli-login') {
      if (Number.isFinite(foregroundGeminiDeadlineAt)) throw Object.assign(Error('AURA_CHAT_DEADLINE_UNSUPPORTED'), { preDispatch: true });
      // The vendor CLI has no JSON mode; ask for it in words and let the caller's own parser decide.
      const asked = responseFormat ? [...messages, { role: 'user', content: 'Reply with a single valid JSON value and nothing else.' }] : messages;
      return cliComplete(p.id, { messages: asked, model: model || '', env: this.env, ...this.cli });
    }
    // Anthropic's OpenAI-compatibility layer rejects temperature values below 1 on current Claude
    // families. Omitting temperature lets the provider use its valid default while keeping the generic
    // OpenAI-compatible path for every other provider.
    const includeTemperature = p.id !== 'anthropic' && temperature != null;
    const body = { model: selectedModel, messages, ...(includeTemperature ? { temperature } : {}), ...(responseFormat ? { response_format: responseFormat } : {}), ...(maxTokens == null ? {} : { max_tokens: maxTokens }), ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}) };
    const timeoutMs = providerCallTimeoutMs(p, { foregroundGeminiDeadlineAt });
    const started = Date.now();
    const res = await withLocalOllamaContext(fetch, this.env)(`${trimSlash(p.baseUrl)}/chat/completions`, { method: 'POST', headers: this.headers(p), body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    if (!res.ok) throw new Error(`PROVIDER_HTTP_${res.status}: ${text.slice(0, 400)}`);
    const parsed = JSON.parse(text);
    const content = parsed?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('PROVIDER_EMPTY_COMPLETION');
    return { providerId: p.id, model: parsed?.model || selectedModel, content, finishReason: parsed?.choices?.[0]?.finish_reason == null ? null : String(parsed.choices[0].finish_reason), latencyMs: Date.now() - started, requestHash: sha(body), responseHash: sha(text), usage: parsed?.usage || null };
  }
}
