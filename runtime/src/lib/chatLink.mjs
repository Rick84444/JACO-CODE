// Where a chat can be opened again. An assistant may report its own address, so only a conversation on a known
// assistant site is accepted; anything else would let a note put an arbitrary link in front of the operator.
const APPS = {
  'chatgpt.com': 'ChatGPT', 'chat.openai.com': 'ChatGPT', 'claude.ai': 'Claude', 'gemini.google.com': 'Gemini',
  'aistudio.google.com': 'Google AI Studio', 'meta.ai': 'Meta AI', 'www.meta.ai': 'Meta AI', 'grok.com': 'Grok',
  'copilot.microsoft.com': 'Copilot', 'chat.mistral.ai': 'Mistral', 'www.perplexity.ai': 'Perplexity',
};
export const CHAT_URL_MAX = 500;

/** The cleaned address, or null when it is not a conversation on a known assistant site. */
export function chatUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > CHAT_URL_MAX) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!Object.hasOwn(APPS, url.hostname) || url.pathname.length < 2) return null;
  url.hash = '';
  return url.href;
}

export function chatApp(value) {
  const url = chatUrl(value);
  return url ? APPS[new URL(url).hostname] : null;
}
