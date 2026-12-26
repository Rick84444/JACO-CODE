// Which chat app a grant belongs to. The label comes from facts the Worker already stores: the redirect host the app
// registered (it cannot be spoofed by a display name) and, for apps without a web host, the client name.
const HOSTS = [
  ['chatgpt', 'ChatGPT', /(^|\.)(chatgpt\.com|openai\.com)$/],
  ['claude', 'Claude', /(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/],
  ['gemini', 'Gemini', /(^|\.)(gemini\.google\.com|bard\.google\.com|aistudio\.google\.com)$/],
  ['muse', 'Meta Muse', /(^|\.)(meta\.ai|meta\.com|facebook\.com)$/],
];
const NAMES = [
  ['chatgpt', 'ChatGPT', /chatgpt|openai/i],
  ['claude-code', 'Claude Code', /claude[ -]?code/i],
  ['claude', 'Claude', /claude|anthropic/i],
  ['gemini', 'Gemini', /gemini|bard/i],
  ['muse', 'Meta Muse', /muse|meta ai|meta\.ai/i],
  ['vscode', 'VS Code', /vs ?code|visual studio code|copilot/i],
  ['cursor', 'Cursor', /cursor/i],
];

/** @returns {{app:string,label:string,kind:'oauth'|'token',host:string}} */
export function identifyAssistant({ clientId, clientName, redirectUri } = {}) {
  let host = '';
  try { host = new URL(String(redirectUri || '')).hostname.toLowerCase(); } catch { /* personal tokens have no redirect */ }
  const name = String(clientName || '');
  if (clientId === 'personal-token') {
    const byName = NAMES.find(([, , re]) => re.test(name));
    return { app: byName ? byName[0] : 'token', label: byName ? byName[1] : (name || 'Personal token'), kind: 'token', host: '' };
  }
  // Claude Code and editors use a loopback redirect, so only the client name can tell them apart.
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') {
    const byName = NAMES.find(([, , re]) => re.test(name));
    return { app: byName ? byName[0] : 'local', label: byName ? byName[1] : (name || 'Local app'), kind: 'oauth', host: 'localhost' };
  }
  const byHost = HOSTS.find(([, , re]) => re.test(host));
  if (byHost) return { app: byHost[0], label: byHost[1], kind: 'oauth', host };
  const byName = NAMES.find(([, , re]) => re.test(name));
  if (byName) return { app: byName[0], label: byName[1], kind: 'oauth', host };
  return { app: 'other', label: name || host || 'Other assistant', kind: 'oauth', host };
}


// Display-only reference shared by Link and the authenticated account response.
// It is derived from the grant id, not a credential and never used for authority.
export async function assistantReference(id) {
  if(typeof id!=='string'||!/^[A-Za-z0-9_-]{22,43}$/.test(id))return null;
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('jaco-assistant-reference:'+id));
  return [...new Uint8Array(digest)].slice(0,6).map(b=>b.toString(16).padStart(2,'0')).join('');
}
