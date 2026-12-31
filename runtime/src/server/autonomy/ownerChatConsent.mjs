import { randomUUID, verify } from 'node:crypto';

// Host-only additional check. Never expose construction, key selection or
// observed target fields to an MCP caller. Does not grant OS/tool permissions.
export function ownerChatConsent({store, pinnedOwnerKey, now = Date.now}) {
  if (pinnedOwnerKey?.type !== 'public' || pinnedOwnerKey.asymmetricKeyType !== 'ed25519')
    throw Error('OWNER_KEY_REQUIRED');
  let pending, accepted;
  function binding(target) {
    const {mandateId, owner, client, device, hostSession, windowToken, url, processName, action} = target;
    const fields = [mandateId, owner, client, device, hostSession, windowToken, url, processName, action];
    if (!fields.every(x => typeof x === 'string' && x.trim() && x.length <= 2048)) return null;
    if (!['read','click'].includes(action) || target.authenticated !== true ||
        target.windowVerified !== true || target.sensitive !== false || target.killSwitch !== false) return null;
    const m = store.get(mandateId);
    if (!m?.enabled || m.signedByOperator !== true || m.validity !== 'STANDING' ||
        m.expiresAt !== null || !Number.isSafeInteger(m.revision) || !m.signedAt ||
        m.browserScope !== 'ORIGINS' || !m.allowedDesktopProcesses.includes(processName)) return null;
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash ||
        !m.allowedOrigins.includes(u.origin)) return null;
    return JSON.stringify(['jaco.owner.chat.v1',m.revision,m.signedAt,...fields]);
  }
  function matches(target, record) {
    try { return !!record && record.scope === binding(target); } catch { return false; }
  }
  return Object.freeze({
    request(target) {
      pending = undefined;
      const scope = binding(target);
      if (!scope) throw Error('SCOPE_DENIED');
      const expires = now()+60000;
      const message = JSON.stringify({purpose:'confirm-repeat-use',scope,nonce:randomUUID(),expires});
      pending = {scope,expires,message};
      return message;
    },
    confirm(target, signature) {
      const p = pending;
      pending = undefined;
      if (!p || now() >= p.expires || !matches(target,p) ||
          !Buffer.isBuffer(signature) || signature.length !== 64 ||
          !verify(null,Buffer.from(p.message),pinnedOwnerKey,signature)) return false;
      accepted = {scope:p.scope};
      return true;
    },
    covers(target) { return matches(target,accepted); },
    // Host-only lookup. A match is not a grant. Recheck covers() against
    // fresh trusted observations before each read/action, including after awaits.
    resolveWindow(context, observations) {
      if (!accepted || !context || !Array.isArray(observations) ||
          observations.length < 1 || observations.length > 8) return null;
      const seen = new Set();
      let match = null;
      for (const w of observations) {
        if (!w || typeof w.windowToken !== 'string' || !w.windowToken.trim() ||
            seen.has(w.windowToken)) return null;
        const {windowToken,url,processName,windowVerified,sensitive} = w;
        seen.add(windowToken);
        if (!matches({...context,windowToken,url,processName,windowVerified,sensitive},accepted)) continue;
        if (match !== null) return null;
        match = windowToken;
      }
      return match;
    },
    clear() { pending = accepted = undefined; }
  });
}
