// Aura chat is a client of the canonical Aura cost engine; it does not own token prices.
import { validPlannerModelId } from '../../../../agents/lib/planner-choice.mjs';
import {
  auraProviderPrices, ollamaCloudPrices, ollamaCloudCostUsd, modelPrice, novaProviderCostUsd,
  auraCostQuote, auraCostSettlement, NOT_BILLED_FAILURE,
} from '../aura/costEngine.mjs';
export {
  auraProviderPrices, ollamaCloudPrices, ollamaCloudCostUsd, modelPrice, novaProviderCostUsd,
  auraCostQuote, auraCostSettlement, NOT_BILLED_FAILURE,
} from '../aura/costEngine.mjs';

// Gemini 2.5 and other thinking models spend hidden reasoning tokens from the same output budget. At 700
// tokens Gemini 2.5 Flash thought for ~680 and the operator got half a sentence (2026-11-07), so the budget
// leaves room for a full answer and thinking is held low where the provider supports it.
const MAX_OUTPUT_TOKENS = Math.max(256, Math.min(8192, Number(process.env.JACO_AURA_CHAT_MAX_TOKENS) || 2048));
const THINKS_BY_DEFAULT = new RegExp('(^|[/])gemini-(2[.]5|3)', 'i');
const LOCAL_PROMPT_BYTES = 12000;
const REMOTE_PROMPT_BYTES = 200000;

export function auraPromptByteLimit({ local, cloudRelay = false } = {}) {
  // Do not increase local context speculatively. Remote providers may accept more
  // context, but their actual token window remains provider-specific.
  return local && !cloudRelay ? LOCAL_PROMPT_BYTES : REMOTE_PROMPT_BYTES;
}

export function auraOllamaModelCatalog(env = process.env) {
  const prices = ollamaCloudPrices(env);
  return String(env.JACO_AURA_OLLAMA_CLOUD_MODELS || '').split(',').map(model => model.trim())
    .filter(model => Object.hasOwn(prices, model))
    .filter((model, index, all) => all.indexOf(model) === index);
}

export function auraChatProviderCatalog(providers, env = process.env) {
  const prices = auraProviderPrices(env);
  return providers.list().map(p => {
    const host = new URL(p.baseUrl).hostname;
    const local = ['localhost','127.0.0.1','[::1]'].includes(host);
    const pricedModels = Object.keys(prices).filter(key => key.startsWith(`${p.id}/`)).map(key => key.slice(p.id.length + 1));
    const models = [...new Set([p.defaultModel, ...(p.id === 'ollama' ? auraOllamaModelCatalog(env) : []), ...pricedModels].filter(Boolean))];
    return { id: p.id, local, defaultModel: p.defaultModel || '', models,
      credentialReady: local || !p.apiKeyEnv || p.credentialConfigured,
      pricedModels: [...new Set([...pricedModels, ...(p.id === 'ollama' ? auraOllamaModelCatalog(env) : [])])],
    };
  });
}

export async function manualAuraProviderCompletion({ providerId, model, system, user, temperature = 0.2 }, { providers, economic, env = process.env, plan = null, background = false, foregroundGeminiDeadlineAt = null }) {
  if (!validPlannerModelId(model)) throw new Error('AURA_MODEL_INVALID');
  if (Number.isFinite(foregroundGeminiDeadlineAt)) {
    if (foregroundGeminiDeadlineAt - Date.now() < 4_000) throw Object.assign(Error('AURA_CHAT_BUDGET_SPENT'), { preDispatch: true });
    if (providerId === 'chatgpt-plan' || providerId === 'ollama') throw Object.assign(Error('AURA_CHAT_DEADLINE_UNSUPPORTED'), { preDispatch: true });
  }
  // The operator's own ChatGPT plan (chatgptPlanSession.mjs): included in their subscription, so no API spend is
  // reserved. It is offered only where the caller hands in the signed-in session.
  if (providerId === 'chatgpt-plan' && plan) {
    if (typeof system !== 'string' || typeof user !== 'string') throw new Error('AURA_CHAT_PROMPT_INVALID');
    if (Buffer.byteLength(system + user, 'utf8') > auraPromptByteLimit({ local: false })) throw new Error('AURA_CHAT_PROMPT_TOO_LARGE');
    const result = await plan.complete({ model, system, user, background });
    return { text: result.content, finishReason: result.finishReason ?? null, provider: providerId, model: result.model || model, local: false, costStatus: 'PLAN' };
  }
  const entry = auraChatProviderCatalog(providers, env).find(p => p.id === providerId);
  if (!entry) throw new Error('AURA_PROVIDER_NOT_REGISTERED');
  if (!entry.credentialReady) throw new Error('AURA_PROVIDER_CREDENTIAL_MISSING');
  if (providerId === 'ollama' && auraOllamaModelCatalog(env).includes(model)) {
    return manualAuraOllamaCompletion({ model, system, user, temperature }, { providers, economic, env });
  }
  if (typeof system !== 'string' || typeof user !== 'string') throw new Error('AURA_CHAT_PROMPT_INVALID');
  const bytes = Buffer.byteLength(system + user, 'utf8');
  if (bytes > auraPromptByteLimit({ local: entry.local, cloudRelay: /(?:-cloud|:cloud)$/.test(model) })) throw new Error('AURA_CHAT_PROMPT_TOO_LARGE');
  const configured = auraProviderPrices(env)[`${providerId}/${model}`];
  // A cloud model can be served through a loopback relay; its suffix must not bypass cost accounting.
  const isCloudSuffix = /(?:-cloud|:cloud)$/.test(model);
  const price = configured || (entry.local && !isCloudSuffix ? null : modelPrice(providerId, model, env));
  const local = (entry.local && !configured && !isCloudSuffix) || Boolean(price?.free);
  let reservation = null;
  let quote = null;
  if (!local) {
    quote = auraCostQuote({ providerId, model, promptBytes: bytes, maxTokens: MAX_OUTPUT_TOKENS, env });
    const auth = economic.authorizeCloud({ estimatedUsd: quote.estimatedUsd, purpose: 'manual-aura-chat',
      metadata: { providerId, model, priceSource: quote.priceSource, auraCostQuote: quote, providerInvoiceVerified: false } });
    if (!auth.allowed) throw new Error(`AURA_CLOUD_DENIED:${auth.reason}`);
    reservation = auth.reservationId;
  }
  try {
    const result = await providers.chat({ providerId, model, maxTokens: MAX_OUTPUT_TOKENS, temperature,
      ...(Number.isFinite(foregroundGeminiDeadlineAt) ? { foregroundGeminiDeadlineAt } : {}),
      ...(THINKS_BY_DEFAULT.test(model) ? { reasoningEffort: 'low' } : {}),
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }] });
    const finishReason = result.finishReason ?? null;
    if (local) return { text: result.content, finishReason, provider: providerId, model: result.model || model, local: !price?.free, costStatus: price?.free ? 'FREE' : 'LOCAL' };
    let settlement;
    try { settlement = auraCostSettlement(quote, result.usage); }
    catch {
      economic.markCloudOutcomeUnknown(reservation, 'provider usage missing or outside reserved bounds');
      return { text: result.content, finishReason, provider: providerId, model: result.model || model, local: false, costStatus: 'OUTCOME_UNKNOWN' };
    }
    economic.settleCloud(reservation, settlement.costUsd, result.usage);
    return { text: result.content, finishReason, provider: providerId, model: result.model || model, local: false, costStatus: 'SETTLED', costUsd: settlement.costUsd,
      priceSource: settlement.priceSource, providerInvoiceVerified: false };
  } catch (error) {
    if (reservation) {
      if (error?.preDispatch === true) economic.releaseReservation(reservation, 'request rejected before dispatch');
      else if (NOT_BILLED_FAILURE.test(String(error?.message || ''))) {
        // Preserve rate-limit status for Google's durable per-model cooldown.
        const status = /^PROVIDER_HTTP_(\d{3}):/.exec(String(error?.message || ''))?.[1] || 'unknown';
        economic.releaseReservation(reservation, 'provider returned HTTP ' + status + ' without generation');
      }
      else economic.markCloudOutcomeUnknown(reservation, 'provider request failed after dispatch');
    }
    // Unknown post-dispatch outcome must not start another reserve model. A pre-dispatch failure is separate.
    if (Number.isFinite(foregroundGeminiDeadlineAt) && error?.preDispatch !== true && !NOT_BILLED_FAILURE.test(String(error?.message || ''))) throw Error('AURA_PROVIDER_OUTCOME_UNKNOWN');
    throw error;
  }
}

export async function manualAuraOllamaCompletion({ model, system, user, temperature = 0.2 }, { providers, economic, env = process.env }) {
  const price = ollamaCloudPrices(env)[model];
  if (!price) throw new Error('AURA_CLOUD_MODEL_NOT_PRICED');
  if (!auraOllamaModelCatalog(env).includes(model)) throw new Error('AURA_CLOUD_MODEL_NOT_CONFIGURED');
  if (typeof system !== 'string' || typeof user !== 'string') throw new Error('AURA_CHAT_PROMPT_INVALID');
  const promptBytes = Buffer.byteLength(system + user, 'utf8');
  if (promptBytes > auraPromptByteLimit({ local:false, cloudRelay:true })) throw new Error('AURA_CHAT_PROMPT_TOO_LARGE');

  // Bytes bound the number of input tokens for these text prompts. Reserve the
  // worst case before sending; missing usage or a transport error stays unknown.
  const quote = auraCostQuote({ providerId: 'ollama-cloud', model, promptBytes, maxTokens: MAX_OUTPUT_TOKENS, env });
  const authorization = economic.authorizeCloud({ estimatedUsd: quote.estimatedUsd, purpose: 'manual-aura-chat',
    metadata: { providerId: 'ollama-cloud', model, priceSource: quote.priceSource, auraCostQuote: quote, providerInvoiceVerified: false } });
  if (!authorization.allowed) throw new Error(`AURA_CLOUD_DENIED:${authorization.reason}`);

  try {
    const result = await providers.chat({
      providerId: 'ollama', model, maxTokens: MAX_OUTPUT_TOKENS, temperature,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    });
    let settlement;
    try { settlement = auraCostSettlement(quote, result.usage); }
    catch {
      economic.markCloudOutcomeUnknown(authorization.reservationId, 'provider usage missing or outside reserved bounds');
      return { text: result.content, provider: 'ollama', model, local: false, costStatus: 'OUTCOME_UNKNOWN' };
    }
    economic.settleCloud(authorization.reservationId, settlement.costUsd, result.usage);
    return { text: result.content, provider: 'ollama', model, local: false, costStatus: 'SETTLED', costUsd: settlement.costUsd,
      priceSource: settlement.priceSource, providerInvoiceVerified: false };
  } catch (error) {
    if (/^PROVIDER_HTTP_402:/.test(String(error?.message || ''))) {
      economic.releaseReservation(authorization.reservationId, 'provider subscription required; no inference');
    } else {
      economic.markCloudOutcomeUnknown(authorization.reservationId, 'provider request failed after dispatch');
    }
    throw error;
  }
}

// The default chat tries SEER's local model first. When that has no answer, the chat falls back to a
// provider the operator has connected (key saved, not local), through the budgeted path, so a message
// is answered instead of failing. Free models first, then the usual cheap ones, then any other.
const FALLBACK_ORDER = ['groq', 'deepseek', 'openrouter', 'gemini', 'qwen', 'mistral', 'together', 'xai', 'openai', 'anthropic'];
export function chatFallbackChoice(providers, env = process.env, { exclude = null } = {}) {
  const ready = auraChatProviderCatalog(providers, env).filter(p => !p.local && p.credentialReady && p.defaultModel && p.id !== exclude);
  const rank = p => (p.id === 'openrouter' && /:free$/i.test(p.defaultModel) ? -1 : (i => (i < 0 ? FALLBACK_ORDER.length : i))(FALLBACK_ORDER.indexOf(p.id)));
  const best = ready.sort((a, b) => rank(a) - rank(b))[0];
  return best ? { providerId: best.id, model: best.defaultModel } : null;
}

// What the operator sees when a chat message cannot be answered: what is wrong in plain language and the
// one thing to do about it. `action` is a button in the chat: enable-cloud | open-budget | open-providers.
export function chatFailureHint(error, { hasProvider = true } = {}) {
  const text = String(error?.message || error || '');
  const code = /AURA_CLOUD_DENIED:([A-Z_]+)/.exec(text)?.[1] || '';
  if (code === 'CLOUD_DISABLED_BY_POLICY') return { code, message: 'Cloud models are turned off, so I cannot answer through a cloud model. Turn them on and I will answer within your budget.', action: 'enable-cloud', actionLabel: 'Turn on cloud' };
  if (code === 'DAILY_BUDGET_LIMIT' || code === 'MONTHLY_BUDGET_LIMIT') return { code, message: `The budget is not enough right now (${code === 'DAILY_BUDGET_LIMIT' ? 'daily limit' : 'monthly limit'}). Raise the limit or release reserved spend under Providers.`, action: 'open-budget', actionLabel: 'Open budget' };
  if (code === 'TASK_COST_LIMIT') return { code, message: 'The answer would cost more than the per-task limit. Raise it under Providers.', action: 'open-budget', actionLabel: 'Open budget' };
  if (/SIWC_BACKGROUND_CONSENT_REQUIRED/.test(text)) return { code: 'BACKGROUND_CONSENT_REQUIRED', message: 'Select the ChatGPT plan for chat and missions under Providers, then send the order again.', action: 'open-providers', actionLabel: 'Open Providers' };
  if (/AURA_PROVIDER_CREDENTIAL_MISSING|PROVIDER_KEY_MISSING/.test(text)) return { code: 'KEY_MISSING', message: 'The selected provider has no key. Add it under Providers.', action: 'open-providers', actionLabel: 'Open Providers' };
  if (/PROVIDER_HTTP_401|PROVIDER_HTTP_403/.test(text)) return { code: 'KEY_REJECTED', message: 'The provider rejected the key. Check that it is valid under Providers.', action: 'open-providers', actionLabel: 'Open Providers' };
  if (/SIWC_PLAN_LIMIT|SIWC_RESPONSE_FAILED|AURA_PLAN_SELECTION_CHANGED|AURA_MODEL_SELECTION_(?:REQUIRED|CHANGED)/.test(text)) return { code: 'MODEL_SELECTION_REQUIRED', message: 'The selected model could not answer. Choose a working model in Desktop. No automatic provider switch was made.', action: 'open-providers', actionLabel: 'Choose model' };
  if (/PROVIDER_HTTP_429/.test(text)) return { code: 'RATE_LIMITED', message: 'The provider is rate limiting requests right now. Try again shortly or choose another model.', action: 'open-providers', actionLabel: 'Choose model' };
  if (/timeout|TimeoutError|aborted/i.test(text)) return { code: 'TIMEOUT', message: 'The model did not answer in time. A local model on weak hardware can be too slow: connect a cloud model under Providers.', action: 'open-providers', actionLabel: 'Connect model' };
  if (!hasProvider || /all_providers_failed|AURA_SEER_CHAT_UNAVAILABLE|NO_PLANNER/.test(text)) return { code: 'NO_MODEL', message: 'No connected model can answer. Connect one under Providers (paste an address such as deepseek.com).', action: 'open-providers', actionLabel: 'Connect model' };
  return { code: 'FAILED', message: `The answer failed: ${text.slice(0, 160)}`, action: 'open-providers', actionLabel: 'Open Providers' };
}
