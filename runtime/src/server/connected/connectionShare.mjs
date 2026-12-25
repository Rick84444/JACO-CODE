// The persisted share is an authorization record, not a preference fallback.
// The caller supplies the fresh revision, keeping the decision deterministic.
export function normalizeConnectionShare(share, fingerprint, agentAccess, newRevision) {
  if (!share || share.fingerprint !== fingerprint) return {access:'off',fingerprint:'changed'};
  if (!['read','full'].includes(share.access) || !['read','write'].includes(agentAccess))
    return {access:'off',fingerprint};
  const access = share.access === 'full' && agentAccess !== 'write' ? 'read' : share.access;
  const revision = access === share.access && typeof share.revision === 'string' && /^[a-f0-9-]{36}$/.test(share.revision) ? share.revision : newRevision;
  return {access,fingerprint,revision};
}
export function connectionShareMatches(previous, current) {
  return Boolean(previous?.revision && current?.revision === previous.revision &&
    current.fingerprint === previous.fingerprint && current.access === previous.access &&
    ['read','full'].includes(current.access));
}
