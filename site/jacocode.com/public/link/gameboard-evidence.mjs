// Display projections only: no inferred evidence, no new data or permissions.
const COMPLETE = new Set(['VERIFIED', 'DONE', 'COMPLETE', 'COMPLETED', 'SUCCEEDED']);
const detail = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
export function planEvidence(node) {
  const status = detail(node?.status, 40).toUpperCase();
  const refs = (Array.isArray(node?.evidenceRefs) ? node.evidenceRefs : [])
    .map(r => detail(r, 160)).filter(Boolean).slice(0, 5);
  const verified = status === 'VERIFIED' && refs.length > 0;
  const label = verified ? 'Verified'
    : COMPLETE.has(status) ? 'Reported complete · not verified'
    : detail(node?.statusText, 80) || status || 'Unknown';
  return { verified, refs, label };
}
export function latestPlanEvidence(nodes) {
  let latest = null;
  for (const node of nodes) {
    const proof = planEvidence(node);
    if (!proof.verified) continue;
    const parsedAt = Date.parse(node.updatedAt);
    const at = Number.isFinite(parsedAt) ? parsedAt : -Infinity;
    if (!latest || at >= latest.at) latest = { node, refs: proof.refs, at };
  }
  return latest;
}
export function workspaceReceiptText(id, receipt) {
  const state = detail(receipt?.status, 30) || 'UNKNOWN';
  const afterHash = receipt?.afterHash;
  const hash = typeof afterHash === 'string' && /^[a-f0-9]{64}$/.test(afterHash) ? afterHash : null;
  const verified = state === 'DONE' && receipt?.verified === true && (receipt.type !== 'write' || hash !== null);
  const mandate = detail(receipt?.mandateId, 120);
  return [
    'Action: '+id,
    'Status: '+state+' · '+(verified?'verified':'not verified'),
    'Mandate: '+(mandate||'not reported'),
    ...(verified&&hash?['SHA-256: '+hash]:receipt?.type==='write'?['SHA-256: not verified']:[]),
  ].join('\n');
}
