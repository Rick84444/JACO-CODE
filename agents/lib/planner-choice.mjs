// The operator's choice of Nova's planner model. The runtime writes it from the GUI
// (IDE sidebar Providers > Nova planner, POST /api/nova/planner); Nova reads it on every planning turn, so a
// switch applies from the next turn without a restart. Only the providers and models listed here
// can be chosen. A paid choice still needs JACO_ALLOW_PAID_MODELS=1 and stays under Nova's daily
// dollar ceiling (JACO_NOVA_PAID_USD_PER_DAY).
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { budgetedNovaOllamaCall } from './nova-ollama-cost.mjs';
import { isJacoComputeModel, jacoComputeEndpoint, jacoComputeUsage, toJacoComputeRequest } from './jaco-compute.mjs';
import { credential } from './secret-store.mjs';

// `extra` is the providers the operator connected in the IDE (the runtime's registry, with the models they
// really list): they are offered next to the fixed ones, merged by name, and any model a connected provider
// serves can be chosen. Without it only the fixed list below exists, which is what hid every provider
// connected from a URL or a key (operator 2026-10-13: "can't switch to the LLM I want on mobile").
export function plannerChoices(env = process.env, extra = {}) {
  const fixed = fixedPlannerChoices(env);
  for (const [name, c] of Object.entries(extra || {})) {
    if (!c || !Array.isArray(c.models)) continue;
    const known = fixed[name];
    if (known) fixed[name] = { ...known, url: c.url || known.url, models: c.local === true ? [...new Set(c.models)] : [...new Set([...known.models, ...c.models])], ...(c.local === true ? { keyEnv: c.keyEnv || null, paid: false } : {}), dynamic: true };
    else fixed[name] = { label: c.label || name, paid: Boolean(c.paid), keyEnv: c.keyEnv || null, url: c.url, models: [...new Set(c.models)], dynamic: true };
  }
  return fixed;
}

// A configured key is not a requirement for an unauthenticated loopback server.
// Share this decision between the GUI and worker registry route.
export function registryPlannerEndpoint(provider) {
  let parsed;
  try { parsed = new URL(String(provider.baseUrl)); } catch { return null; }
  if (parsed.username || parsed.password || parsed.hash) return null;
  const local = parsed.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(parsed.hostname);
  if (!local && parsed.protocol !== 'https:') return null;
  const envKey = local && !provider.credentialConfigured ? null : (provider.apiKeyEnv || null);
  return { local, envKey, authRequired: Boolean(envKey), url: String(provider.baseUrl).replace(/\/+$/, '') + '/chat/completions' };
}

// Registration and a missing optional API key do not mean a local server is online.
// The live model list is the evidence; retain the configured alias for reachable LM Studio/llama.cpp.
export function registryLocalPlannerStatus(provider, endpoint, listed) {
  if (!endpoint?.local) return null;
  const ids = (Array.isArray(listed?.models) ? listed.models : []).filter(m => typeof m === 'string' && !nonTextModelKind(m));
  const models = ids.filter(validPlannerModelId);
  if (listed?.ok === true && ids.length && ['lmstudio','llamacpp'].includes(provider.id) && validPlannerModelId(provider.defaultModel)) models.push(provider.defaultModel);
  const reason = listed?.ok !== true ? 'LOCAL_ENDPOINT_UNREACHABLE' : !models.length ? 'LOCAL_MODEL_NOT_LISTED' : null;
  return { models: [...new Set(models.length ? models : validPlannerModelId(provider.defaultModel) ? [provider.defaultModel] : [])], unavailableReason: reason };
}

const keyOf = (choice, env) => (choice.keyEnv ? credential(choice.keyEnv, { env }) : 'ok');

// Services do not agree on whether OLLAMA_BASE_URL names the bare Ollama host
// or its OpenAI-compatible /v1 root. Keep endpoint construction in one owner so
// a production environment ending in /v1 never becomes /v1/v1/chat/completions.
export function openAiChatCompletionsUrl(base, fallback = 'http://127.0.0.1:11434') {
  const root = String(base || fallback).replace(/\/+$/, '').replace(/\/v1$/i, '');
  return `${root}/v1/chat/completions`;
}

// The Hugging Face token can publish, so launcher-started workers do not inherit it from .env.
// The GUI must not offer a model the agent cannot then authenticate to.
export const WORKER_WITHHELD_KEY = /^(HUGGINGFACE_TOKEN|HF_TOKEN)$/;
export function agentCanUseKey(keyEnv, { env = process.env, store = null } = {}) {
  if (!keyEnv || !WORKER_WITHHELD_KEY.test(keyEnv)) return true;
  return Boolean(credential(keyEnv, { env: { ...env, [keyEnv]: '' }, store }));
}

function fixedPlannerChoices(env = process.env) {
  // Runtime service configuration exposes Ollama through its OpenAI-compatible
  // `/v1` base, while developer shells commonly provide the bare host. Accept
  // both forms so the canonical planner probe never constructs
  // `/v1/v1/chat/completions` after a production restart.
  return {
    // Ollama Cloud uses metered tokens. Nova reserves cost through Continuum.
    'ollama-cloud': {
      label: 'Ollama Cloud', paid: true, keyEnv: 'OLLAMA_API_KEY', url: `${env.OLLAMA_CLOUD_URL || 'https://ollama.com'}/v1/chat/completions`,
      models: [...new Set([env.OLLAMA_CLOUD_MODEL, ...String(env.JACO_OLLAMA_CLOUD_MODELS || '').split(',')].map(v => String(v || '').trim()).filter(Boolean))],
    },
    // Hugging Face Inference Providers: free monthly credits, then billed per token.
    huggingface: {
      label: 'Hugging Face', paid: true, keyEnv: env.HF_TOKEN ? 'HF_TOKEN' : 'HUGGINGFACE_TOKEN', url: 'https://router.huggingface.co/v1/chat/completions',
      models: ['prism-ml/Ternary-Bonsai-27B-gguf', 'prism-ml/Ternary-Bonsai-27B-AWQ-4bit'],
    },
    deepseek: {
      label: 'DeepSeek', paid: true, keyEnv: 'DEEPSEEK_API_KEY', url: 'https://api.deepseek.com/v1/chat/completions',
      // deepseek-flash stalled without answering on 2026-10-01 while deepseek-v4-pro answered in ~1 s.
      models: ['deepseek-v4-pro', 'deepseek-flash'],
    },
    groq: {
      label: 'Groq (gratis)', paid: false, keyEnv: 'GROQ_API_KEY', url: 'https://api.groq.com/openai/v1/chat/completions',
      models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
    },
    openrouter: {
      label: 'OpenRouter (gratis)', paid: false, keyEnv: 'OPENROUTER_API_KEY', url: 'https://openrouter.ai/api/v1/chat/completions',
      models: ['qwen/qwen3.8-27b:free', 'google/gemma-4-31b-it:free'],
    },
    ollama: {
      label: 'Ollama (lokal)', paid: false, keyEnv: null, url: openAiChatCompletionsUrl(env.OLLAMA_BASE_URL),
      models: [...new Set([env.OLLAMA_MODEL, env.JACO_OLLAMA_LOCAL_MODEL || 'gemma3:4b'].filter(Boolean))],
    },
  };
}

// Core writes the operator's model selection under WORKSPACE_ROOT/.jaco/state.
// An explicit cross-process path always wins; otherwise WORKSPACE_ROOT takes
// precedence over the directory used to launch a Node runtime. This keeps the
// same file visible from Core, SEER and the local executor on Windows/Termux.
export function plannerChoiceFile(env = process.env) {
  if (env.JACO_PLANNER_CHOICE_FILE) return env.JACO_PLANNER_CHOICE_FILE;
  return join(env.JACO_WORKSPACE_ROOT || env.JACO_RUNTIME_DIR || process.cwd(), '.jaco', 'state', 'provider-preference.json');
}

// Provider listings mix chat models with speech, embedding, image and video models. Those cannot
// plan: a saved gemini-2.5-pro-preview-tts answered every Nova turn with HTTP 400 (2026-10-31).
const NON_TEXT_MODEL = [
  ['tts', /(^|[-_/.:])tts([-_/.:]|$)|text-to-speech/i],
  ['embedding', /embed/i],
  ['audio', /(^|[-_/.:])(native-audio|audio|whisper|transcribe|live)([-_/.:]|$)/i],
  ['image', /(^|[-_/.:])(imagen|image|dall-e|flux|stable-diffusion)([-_/.:]|$)/i],
  ['video', /(^|[-_/.:])veo([-_/.:]|$)/i],
  ['attributed-qa', /(^|[-_/.:])aqa([-_/.:]|$)/i],
  ['moderation', /moderation|guard([-_/.:]|$)/i],
];
// The same allow-list is enforced by Aura's planner choice, probe and Continuum reservation.
// Valid connected models may include /, @ and +, and may be up to 160 characters.
export const validPlannerModelId = value => /^[\w.:/@+-]{1,160}$/.test(String(value || ''));

export function nonTextModelKind(model) {
  return NON_TEXT_MODEL.find(([, pattern]) => pattern.test(String(model || '')))?.[0] || null;
}

// A saved choice of a model that cannot plan is ignored (the file is kept for the operator to see),
// so Nova falls back to its automatic chain instead of failing every turn.
export function readPlannerChoice(file) {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    return saved && typeof saved.provider === 'string' && !nonTextModelKind(saved.model) ? saved : null;
  } catch { return null; }
}

export function validatePlannerChoice({ provider, model } = {}, env = process.env, extra = {}) {
  const choice = plannerChoices(env, extra)[String(provider || '')];
  if (!choice) throw new Error(`PLANNER_PROVIDER_UNKNOWN:${provider}`);
  const chosenModel = String(model || choice.models[0] || '');
  // A connected provider may serve more than its listing shows; only the fixed ones are held to their list.
  if (!validPlannerModelId(chosenModel) || (!choice.models.includes(chosenModel) && !choice.dynamic)) throw new Error(`PLANNER_MODEL_UNKNOWN:${provider}/${model}`);
  const kind = nonTextModelKind(chosenModel);
  if (kind) throw new Error(`PLANNER_MODEL_NOT_TEXT:${kind}`);
  if (choice.keyEnv && !keyOf(choice, env)) throw new Error(`PLANNER_KEY_MISSING:${choice.keyEnv}`);
  if (choice.paid && env.JACO_ALLOW_PAID_MODELS === '0') throw new Error('PLANNER_PAID_MODELS_DISABLED:JACO_ALLOW_PAID_MODELS');
  return { provider: String(provider), model: chosenModel, paid: choice.paid };
}

export function writePlannerChoice(file, { provider, model }, by = 'operator', now = new Date()) {
  // The planner is read by Core, SEER and the local executor. Atomic replace
  // prevents an interrupted write from making the selected model disappear.
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const saved = { provider, model, by, at: now.toISOString() };
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(saved, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
  } finally {
    try { rmSync(tmp, { force: true }); } catch {}
  }
  return saved;
}

export function clearPlannerChoice(file) { rmSync(file, { force: true }); }

// One small real call, so the operator sees that the model answers (and how fast) before switching.
// A paid model costs a fraction of a cent per test.
export async function testPlannerModel({ provider, model }, { env = process.env, fetchImpl = fetch, timeoutMs = 60_000, extra = {} } = {}) {
  const choice = plannerChoices(env, extra)[provider];
  if (!choice || !validPlannerModelId(model) || !(choice.models.includes(model) || choice.dynamic)) throw new Error(`PLANNER_MODEL_UNKNOWN:${provider}/${model}`);
  const kind = nonTextModelKind(model);
  if (kind) return { ok: false, provider, model, latencyMs: 0, error: `PLANNER_MODEL_NOT_TEXT:${kind}` };
  const key = choice.keyEnv ? credential(choice.keyEnv, { env }) : '';
  if (choice.keyEnv && !key) throw new Error(`PLANNER_KEY_MISSING:${choice.keyEnv}`);
  // Aura owns the provider switch. Every potentially billable probe must use the same
  // Continuum reservation as SEER and Nova; the previous path only budgeted ollama-cloud.
  const endpoint = new URL(choice.url);
  const loopback = endpoint.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
  const cloudRelay = /(?:-cloud|:cloud)$/i.test(String(model));
  // Only OpenRouter's explicit :free tier is classified as non-billable.
  // An arbitrary connected HTTPS provider cannot bypass Continuum by naming a model ":free".
  const metered = !loopback && !(provider === 'openrouter' && /:free$/i.test(String(model)));
  const started = Date.now();
  try {
    if (loopback && cloudRelay) throw new Error('OLLAMA_CLOUD_RELAY_NOT_RESERVABLE');
    if (!loopback && endpoint.protocol !== 'https:') throw new Error('PLANNER_ENDPOINT_UNTRUSTED');
    if (metered && env.JACO_ALLOW_PAID_MODELS === '0') throw new Error('PAID_PROVIDER_DISABLED');
    // The agent plans through tool calls, so the test request offers one: a model that answers text but refuses tools would pass a
    // plain test and then leave every mission without a planner.
    // The operator can explicitly select the existing structured planner for a
    // loopback llama.cpp model. Do not require unsupported native function calls
    // just to verify text inference; this does not verify mission execution.
    // A Gemini computer-use model is not served by the OpenAI-compatible endpoint: probe it the way
    // Nova will call it, natively with the computerUse tool, under the same reservation.
    if (isJacoComputeModel(model) && endpoint.hostname === 'generativelanguage.googleapis.com') {
      const nativeBody = toJacoComputeRequest({ messages: [{ role: 'user', content: 'Reply with the single word OK.' }], maxOutputTokens: 200 });
      const nativeUrl = jacoComputeEndpoint(model);
      const headers = { 'x-goog-api-key': key };
      const nativeResult = await budgetedNovaOllamaCall({ provider: { name: provider, model, url: nativeUrl }, requestBody: nativeBody,
        runtimeUrl: env.JACO_RUNTIME_URL || `http://127.0.0.1:${Number(env.PORT) || 3000}`, token: env.JACO_GATEWAY_TOKEN || env.GATEWAY_TOKEN || '',
        fetchImpl, signal: AbortSignal.timeout(timeoutMs), headers, maxTokens: 200, usageOf: jacoComputeUsage });
      const parts = nativeResult.data?.candidates?.[0]?.content?.parts || [];
      const reply = parts.map(p => p.text || (p.functionCall ? 'tool call' : '')).join('').trim();
      const latencyMs = Date.now() - started;
      if (!nativeResult.response.ok || !reply) return { ok: false, provider, model, latencyMs, status: nativeResult.response.status, error: String(nativeResult.data?.error?.message || 'no answer').slice(0, 300) };
      return { ok: true, provider, model, latencyMs, reply: reply.slice(0, 200), usage: jacoComputeUsage(nativeResult.data), plannerProtocol: 'jaco-compute' };
    }
    const structuredLocal = loopback && env.JACO_NOVA_NATIVE_TOOLS === '0';
    const requestBody = { model, messages: [{ role: 'user', content: 'Reply with the single word OK.' }], max_tokens: 200,
      ...(structuredLocal ? (provider === 'llamacpp' ? { chat_template_kwargs: { enable_thinking: false } } : {}) :
        { tools: [{ type: 'function', function: { name: 'noop', description: 'Does nothing. Do not call it.', parameters: { type: 'object', properties: {} } } }] }) };
    const cloudResult = metered
      ? await budgetedNovaOllamaCall({ provider: { name: provider, model, url: choice.url, key }, requestBody,
        runtimeUrl: env.JACO_RUNTIME_URL || `http://127.0.0.1:${Number(env.PORT) || 3000}`, token: env.JACO_GATEWAY_TOKEN || env.GATEWAY_TOKEN || '',
        fetchImpl, signal: AbortSignal.timeout(timeoutMs) }) : null;
    const res = cloudResult?.response || await fetchImpl(choice.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(timeoutMs),
      ...(loopback ? { redirect: 'error' } : {}),
    });
    const data = cloudResult?.data ?? await res.json().catch(() => null);
    const message = data?.choices?.[0]?.message;
    // A thinking model can use up the short test answer on reasoning; a tool call is an answer too.
    const reply = structuredLocal ? (typeof message?.content === 'string' ? message.content.trim() : '') : (message?.content || message?.reasoning || (message?.tool_calls?.length ? 'tool call' : null));
    const latencyMs = Date.now() - started;
    if (res.status === 400 && /tool|function/i.test(String(data?.error?.message || ''))) return { ok: false, provider, model, latencyMs, status: 400, error: 'PLANNER_MODEL_NO_TOOLS' };
    if (!res.ok || !reply) return { ok: false, provider, model, latencyMs, status: res.status, error: String(data?.error?.message || 'no answer').slice(0, 300) };
    return { ok: true, provider, model, latencyMs, reply: String(reply).trim().slice(0, 200), usage: data?.usage || null, ...(structuredLocal ? { verifiedText: true, verifiedToolCalling: false, plannerProtocol: 'structured' } : {}) };
  } catch (error) {
    return { ok: false, provider, model, latencyMs: Date.now() - started, error: String(error?.message || error).slice(0, 300) };
  }
}
