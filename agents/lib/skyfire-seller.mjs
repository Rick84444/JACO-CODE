// Skyfire seller side: agents pay for the repo scan with a Skyfire KYAPay token (operator 2026-10-02:
// sell to agents). The buyer sends the token in the kyapay-token header (older clients: skyfire-pay-id).
// It is verified locally against Skyfire's JWKS (ES256), and charged with the seller key only after the
// report is delivered, as Skyfire's seller flow prescribes. Shared implementation: packages/jaco-agent-bridge/src/skyfire.mjs.
// Docs: docs.skyfire.xyz (verify-and-extract-data-from-tokens, reference/charge-token).
import {
  SKYFIRE, skyfireEnv, fetchJwks, resetJwksCache, verifyPayToken as verifyPayTokenCore,
  chargeToken as chargeTokenCore, tokenExpiry,
} from '../../packages/jaco-agent-bridge/src/skyfire.mjs';

// Verification and charging live in the shared package; this file keeps the repo-scan pricing and the
// env-based public API (SKYFIRE_API_KEY, SKYFIRE_SELLER_SERVICE_ID, ...) that the gateway already uses.
export { SKYFIRE, skyfireEnv, fetchJwks, resetJwksCache, tokenExpiry };
const API = 'https://api.skyfire.xyz';

export function repoScanPriceUsd(env = process.env) {
  const v = Number(env.SKYFIRE_REPO_SCAN_PRICE_USD ?? 9);
  return Number.isFinite(v) && v > 0 ? v : 9;
}

export function verifyPayToken(token, { env = process.env, fetchImpl = fetch, now = Date.now(), minUsd = repoScanPriceUsd(env), expectedSellerId } = {}) {
  return verifyPayTokenCore(token, { env, fetchImpl, now, minUsd, expectedSellerId });
}

export function chargeToken(token, amountUsd, { env = process.env, fetchImpl = fetch } = {}) {
  return chargeTokenCore(token, amountUsd, { apiKey: env.SKYFIRE_API_KEY, fetchImpl });
}

// Updating a Skyfire service deactivates it until Skyfire's team approves it, and only an approved
// service can be activated (2026-10-03). The gateway checks this periodically and activates the
// service once it is approved, so nobody has to watch for the approval.
export async function ensureServiceActive({ env = process.env, fetchImpl = fetch } = {}) {
  const key = env.SKYFIRE_API_KEY, id = env.SKYFIRE_SELLER_SERVICE_ID;
  if (!key || !id) return { state: 'NOT_CONFIGURED' };
  const headers = { 'skyfire-api-key': key };
  const res = await fetchImpl(`${API}/api/v1/agents/seller-services`, { headers, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return { state: 'ERROR', error: `HTTP_${res.status}` };
  const body = await res.json().catch(() => null);
  const service = (Array.isArray(body) ? body : body?.data || []).find(s => s.id === id);
  if (!service) return { state: 'NOT_FOUND' };
  if (service.active) return { state: 'ACTIVE', approved: Boolean(service.approved) };
  if (!service.approved) return { state: 'AWAITING_APPROVAL' };
  const act = await fetchImpl(`${API}/api/v1/agents/seller-services/${encodeURIComponent(id)}/activate`, { method: 'POST', headers, signal: AbortSignal.timeout(20_000) });
  return act.ok ? { state: 'ACTIVATED' } : { state: 'ERROR', error: `ACTIVATE_HTTP_${act.status}` };
}
