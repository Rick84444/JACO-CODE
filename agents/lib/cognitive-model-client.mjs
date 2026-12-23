/**
 * Model access for the Cognitive Lab tool loop through JACO's canonical CLI brains (runtime cliBrains.mjs):
 * the operator's own signed-in Claude Code, Codex (ChatGPT plan) or Gemini CLI, tool-less, prompt on stdin and an
 * allow-listed environment so an API key cannot silently switch a subscription to metered billing.
 * Cost is reported only when the CLI reports it (Claude Code); it is never estimated.
 */
import { BRAINS, complete as brainComplete } from '../../runtime/src/server/connected/cliBrains.mjs';

const CALL_TIMEOUT_MS = 10 * 60_000;
export const PROVIDERS = Object.freeze(Object.values(BRAINS).map(b => b.providerId));

export function createModelClient({ provider = 'claude-cli', model, env = process.env, spawnImpl, complete = brainComplete } = {}) {
  if (!PROVIDERS.includes(provider)) throw new Error('MODEL_PROVIDER_UNKNOWN');
  return {
    provider, model: model ?? null,
    async complete({ system, prompt }) {
      const out = await complete(provider, { model: model ?? undefined, env, spawnImpl, timeoutMs: CALL_TIMEOUT_MS,
        messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] });
      return { text: out.content, costUsd: typeof out.costUsd === 'number' ? out.costUsd : null, model: out.model, usage: out.usage ?? null };
    },
  };
}
