// Skyfire buyer side for the Agent Exchange: mints the pay tokens Aura attaches to an offer.
// One token per payee: a pass token to JACO for the fee, a job token to the provider for the price.
// The buyer key lives in JACO's existing encrypted secret store (agents/lib/secret-store.mjs) under
// SKYFIRE_BUYER_SECRET; it is read in-process by the caller and never logged, returned or persisted here.
//
// Endpoint and fields from Skyfire's documentation (checked 2026-12-10):
//   POST {base}/api/v1/tokens, header `skyfire-api-key`, JSON body
//   {type:'pay', sellerServiceId, tokenAmount (USD decimal string), expiresAt (epoch seconds), buyerTag?}
//   200 -> {token}; errors -> {code, message}.
//   https://docs.skyfire.xyz/reference/create-token , https://docs.skyfire.xyz/docs/create-token
//   Base URLs: https://docs.skyfire.xyz/reference/environments
export const SKYFIRE_BUYER_SECRET = 'SKYFIRE_BUYER_KEY';
const API = { production: 'https://api.skyfire.xyz', sandbox: 'https://api-sandbox.skyfire.xyz' };
const CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN_CHARS = 8192;

export const skyfireApiBase = (env = {}) => (env.SKYFIRE_ENV === 'sandbox' ? API.sandbox : API.production);

export async function createPayToken({ buyerApiKey, sellerServiceId, amountUsd, expiresAt, buyerTag, fetchImpl = fetch, env = process.env } = {}) {
  if (typeof buyerApiKey !== 'string' || !buyerApiKey.trim()) throw new Error('SKYFIRE_BUYER_UNCONFIGURED');
  if (typeof sellerServiceId !== 'string' || !sellerServiceId || sellerServiceId.length > 128) throw new Error('SKYFIRE_SELLER_INVALID');
  const cents = Math.round(Number(amountUsd) * 100);
  if (!Number.isFinite(cents) || cents < 1) throw new Error('SKYFIRE_AMOUNT_INVALID');
  if (!Number.isInteger(expiresAt) || expiresAt <= 0) throw new Error('SKYFIRE_EXPIRY_INVALID');
  const body = { type: 'pay', sellerServiceId, tokenAmount: (cents / 100).toFixed(2), expiresAt };
  if (buyerTag !== undefined) {
    if (typeof buyerTag !== 'string' || !buyerTag || buyerTag.length > 128) throw new Error('SKYFIRE_BUYER_TAG_INVALID');
    body.buyerTag = buyerTag;
  }
  let res;
  try {
    res = await fetchImpl(skyfireApiBase(env) + '/api/v1/tokens', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { 'skyfire-api-key': buyerApiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    });
  } catch { throw new Error('SKYFIRE_UNAVAILABLE'); }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // Only Skyfire's error code is kept; its message text may echo request data.
    const code = typeof data?.code === 'string' && CODE_RE.test(data.code) ? '_' + data.code : '';
    throw new Error(`SKYFIRE_TOKEN_REFUSED_${res.status}${code}`);
  }
  const token = data?.token;
  if (typeof token !== 'string' || token.length > MAX_TOKEN_CHARS || !TOKEN_RE.test(token)) throw new Error('SKYFIRE_TOKEN_RESPONSE_INVALID');
  return token;
}
