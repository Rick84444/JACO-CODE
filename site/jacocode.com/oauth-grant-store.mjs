// Assistant grants for ONE account, stored in that account's Link room (Durable Object storage).
// Only SHA-256 hashes of codes and tokens are stored. Nothing here can select another account.
import { identifyAssistant } from './assistant-apps.mjs';
const PREFIX = 'oauth:v2:grant:';
export const ACCESS_SECONDS = 3600;
const IDLE_SECONDS = 30 * 86400, TOTAL_SECONDS = 90 * 86400;
const ROTATION_GRACE = 60, MAX_GRANTS = 20, MAX_ACCESS = 10, MAX_REFRESH = 10; // parallel refreshes must not push each other out
const ID = /^[A-Za-z0-9_-]{22,43}$/, HASH = /^[A-Za-z0-9_-]{43}$/;

// In private mode a grant is bound to the owner it was given to. Without a required member every account is admitted.
const admitted = (g, member) => !member || g.member === member;
const live = (g, now) => Boolean(g) && g.expiresAt > now && g.idleUntil > now && (g.refresh.length > 0 || g.codeUntil > now);
const summary = g => ({ id: g.id, clientId: g.clientId, clientName: g.clientName, scopes: g.scopes,
  createdAt: g.createdAt, lastUsedAt: g.lastUsedAt, expiresAt: g.expiresAt, quotaExempt: g.exempt === true, ...identifyAssistant(g) });

/** @param {{transaction:(fn:(tx:any)=>Promise<any>)=>Promise<any>}} storage */
export function createGrantStore(storage, { now = () => Math.floor(Date.now() / 1000) } = {}) {
  const read = (tx, id) => ID.test(String(id || '')) ? tx.get(PREFIX + id) : null;
  const withTokens = (g, { access, refresh }, t) => ({
    ...g,
    access: [...(g.access || []).filter(a => a.until > t), { hash: access, until: Math.min(t + ACCESS_SECONDS, g.expiresAt) }].slice(-MAX_ACCESS),
    refresh: [...g.refresh, refresh].slice(-MAX_REFRESH), idleUntil: t + IDLE_SECONDS, lastUsedAt: t,
  });
  const granted = g => ({ scopes: g.scopes, expiresAt: g.access.at(-1).until });
  return {
    async issue({ id, codeHash, challenge, clientId, clientName, redirectUri, scopes, member, exempt, codeSeconds = 120 }) {
      if (!ID.test(String(id || '')) || !HASH.test(String(codeHash || '')) || !HASH.test(String(challenge || '')) ||
          !Array.isArray(scopes) || !scopes.length) return false;
      const t = now();
      return storage.transaction(async tx => {
        // A consent is used once: the grant id comes from the sealed consent form.
        if (await tx.get(PREFIX + id)) return false;
        const grants = [...(await tx.list({ prefix: PREFIX })).entries()];
        const kept = [];
        for (const [key, g] of grants) {
          if (live(g, t)) kept.push([key, g]); else await tx.delete(key);
        }
        // At the cap the least recently used assistant loses access rather than blocking a new sign-in.
        kept.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
        while (kept.length >= MAX_GRANTS) await tx.delete(kept.shift()[0]);
        await tx.put(PREFIX + id, { id, codeHash, codeUntil: t + codeSeconds, codeUsed: false, challenge, clientId, clientName, redirectUri,
          scopes, member: member || null, exempt: exempt === true, createdAt: t, lastUsedAt: t, idleUntil: t + IDLE_SECONDS, expiresAt: t + TOTAL_SECONDS,
          access: [], refresh: [], used: [], previous: null });
        return true;
      });
    },
    /** A personal access token: a grant with no sign-in flow. Only its hash is stored; it ends at the owner's removal or at expiry. */
    async issueToken({ id, hash, clientName, scopes, member, exempt, seconds = TOTAL_SECONDS }) {
      if (!ID.test(String(id || '')) || !HASH.test(String(hash || '')) || !Array.isArray(scopes) || !scopes.length) return false;
      const t = now();
      return storage.transaction(async tx => {
        const kept = [];
        for (const [key, g] of (await tx.list({ prefix: PREFIX })).entries()) { if (live(g, t)) kept.push([key, g]); else await tx.delete(key); }
        kept.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
        if (kept.length >= MAX_GRANTS) return false; // a token never pushes an assistant out; the owner removes one first
        await tx.put(PREFIX + id, { id, codeHash: '', codeUntil: t + seconds, codeUsed: true, challenge: '', clientId: 'personal-token', clientName: String(clientName).slice(0, 60),
          redirectUri: '', scopes, member: member || null, exempt: exempt === true, createdAt: t, lastUsedAt: t, idleUntil: t + seconds, expiresAt: t + seconds,
          access: [{ hash, until: t + seconds }], refresh: [], used: [], previous: null });
        return true;
      });
    },
    async redeem({ id, codeHash, challenge, clientId, redirectUri, access, refresh, member }) {
      const t = now();
      return storage.transaction(async tx => {
        const g = await read(tx, id);
        if (!g || g.codeHash !== codeHash) return null;
        // The right code a second time means it leaked or was replayed: end the grant (RFC 6749 4.1.2).
        if (g.codeUsed) { await tx.delete(PREFIX + id); return null; }
        if (g.codeUntil <= t || g.challenge !== challenge || g.clientId !== clientId || g.redirectUri !== redirectUri ||
            !admitted(g, member)) return null;
        const next = { ...withTokens(g, { access, refresh }, t), codeUsed: true };
        await tx.put(PREFIX + id, next);
        return granted(next);
      });
    },
    async refresh({ id, refreshHash, clientId, access, refresh, member }) {
      const t = now();
      return storage.transaction(async tx => {
        const g = await read(tx, id);
        if (!g || !live(g, t) || g.clientId !== clientId || !admitted(g, member)) return null;
        const current = g.refresh.includes(refreshHash);
        // A rotated token is accepted briefly, for a client that never received the answer or refreshed twice at once.
        const grace = !current && g.previous?.hash === refreshHash && g.previous.until > t;
        if (!current && !grace) {
          // A rotated token used later is a replay: end the grant (RFC 9700 4.14.2).
          if (g.used.includes(refreshHash)) await tx.delete(PREFIX + id);
          return null;
        }
        const next = withTokens(current ? { ...g, refresh: g.refresh.filter(h => h !== refreshHash), used: [...g.used, refreshHash].slice(-40),
          previous: { hash: refreshHash, until: t + ROTATION_GRACE } } : g, { access, refresh }, t);
        await tx.put(PREFIX + id, next);
        return granted(next);
      });
    },
    async verify({ id, accessHash, member }) {
      const t = now();
      return storage.transaction(async tx => {
        const g = await read(tx, id);
        const token = g && live(g, t) && (g.access || []).find(a => a.hash === accessHash && a.until > t);
        if (!token || !admitted(g, member)) return null;
        if (t - g.lastUsedAt > 3600) await tx.put(PREFIX + id, { ...g, lastUsedAt: t, idleUntil: g.clientId === 'personal-token' ? g.expiresAt : t + IDLE_SECONDS });
        return { scopes: g.scopes, expiresAt: token.until, exempt: g.exempt === true };
      });
    },
    async revokeToken({ id, hash, clientId }) {
      return storage.transaction(async tx => {
        const g = await read(tx, id);
        if (!g || g.clientId !== clientId || !(g.refresh.includes(hash) || (g.access || []).some(a => a.hash === hash))) return false;
        await tx.delete(PREFIX + id);
        return true;
      });
    },
    async revoke({ id }) {
      return storage.transaction(async tx => Boolean(await read(tx, id)) && (await tx.delete(PREFIX + id), true));
    },
    async list() {
      const t = now();
      return storage.transaction(async tx => [...(await tx.list({ prefix: PREFIX })).values()]
        .filter(g => live(g, t) && g.codeUsed).map(summary).sort((a, b) => b.lastUsedAt - a.lastUsedAt));
    },
  };
}
