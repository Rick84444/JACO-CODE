// Single Skyfire (KYAPay) owner: verifies ES256 pay tokens against Skyfire's JWKS and charges them.
// Runs unchanged in Node >=24 and Cloudflare Workers: WebCrypto + atob only, no node: imports, no Buffer.
// Docs: docs.skyfire.xyz (verify-and-extract-data-from-tokens, reference/charge-token).
export const SKYFIRE = {
  production: { issuer: 'https://app.skyfire.xyz', jwks: 'https://app.skyfire.xyz/.well-known/jwks.json' },
  sandbox: { issuer: 'https://app-sandbox.skyfire.xyz', jwks: 'https://app-sandbox.skyfire.xyz/.well-known/jwks.json' },
};
const API = 'https://api.skyfire.xyz';
const PAY_TYPES = new Set(['pay+jwt', 'kya-pay+jwt']);

export function skyfireEnv(env = {}) { return env.SKYFIRE_ENV === 'sandbox' ? 'sandbox' : 'production'; }

function b64urlBytes(s) {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64urlJson = s => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

let jwksCache = { at: 0, url: '', keys: [] };
export async function fetchJwks(url, fetchImpl = fetch, now = Date.now()) {
  if (jwksCache.url === url && now - jwksCache.at < 60 * 60_000) return jwksCache.keys;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`SKYFIRE_JWKS_${res.status}`);
  const keys = (await res.json()).keys || [];
  jwksCache = { at: now, url, keys };
  return keys;
}
export function resetJwksCache() { jwksCache = { at: 0, url: '', keys: [] }; }

async function verifyEs256(jwk, signingInput, signature) {
  try {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, new TextEncoder().encode(signingInput));
  } catch { return false; }
}

// Verifies signature and the claims the seller must check; returns { claims, amountUsd, orderId }.
// minUsd has no default: an omitted minimum fails closed (every amount is rejected).
export async function verifyPayToken(token, { env = {}, fetchImpl = fetch, now = Date.now(), minUsd, expectedSellerId } = {}) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('SKYFIRE_TOKEN_MALFORMED');
  let header, claims, signature;
  try { header = b64urlJson(parts[0]); claims = b64urlJson(parts[1]); signature = b64urlBytes(parts[2]); } catch { throw new Error('SKYFIRE_TOKEN_MALFORMED'); }
  if (header.alg !== 'ES256') throw new Error('SKYFIRE_TOKEN_ALG');
  if (!PAY_TYPES.has(header.typ)) throw new Error(`SKYFIRE_TOKEN_TYPE:${header.typ}`);
  const target = SKYFIRE[skyfireEnv(env)];
  const keys = await fetchJwks(target.jwks, fetchImpl, now);
  const jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) throw new Error('SKYFIRE_TOKEN_UNKNOWN_KEY');
  if (!(await verifyEs256(jwk, `${parts[0]}.${parts[1]}`, signature))) throw new Error('SKYFIRE_TOKEN_SIGNATURE');
  const sec = Math.floor(now / 1000);
  if (claims.iss !== target.issuer) throw new Error('SKYFIRE_TOKEN_ISSUER');
  if (claims.env && claims.env !== skyfireEnv(env)) throw new Error('SKYFIRE_TOKEN_ENV');
  if (!Number.isInteger(claims.exp) || claims.exp <= sec) throw new Error('SKYFIRE_TOKEN_EXPIRED');
  if (Number.isInteger(claims.iat) && claims.iat > sec + 60) throw new Error('SKYFIRE_TOKEN_IAT');
  // The token must be issued for this seller service (and seller account, when configured).
  if (expectedSellerId !== undefined && claims.ssi !== expectedSellerId) throw new Error('SKYFIRE_TOKEN_SELLER');
  if (expectedSellerId === undefined || env.SKYFIRE_SELLER_SERVICE_ID) {
    if (!env.SKYFIRE_SELLER_SERVICE_ID) throw new Error('SKYFIRE_SELLER_NOT_CONFIGURED');
    if (claims.ssi !== env.SKYFIRE_SELLER_SERVICE_ID) throw new Error('SKYFIRE_TOKEN_WRONG_SERVICE');
  }
  if (env.SKYFIRE_SELLER_ACCOUNT_ID && claims.aud !== env.SKYFIRE_SELLER_ACCOUNT_ID) throw new Error('SKYFIRE_TOKEN_WRONG_SELLER');
  const cur = String(claims.cur || 'USD').toUpperCase();
  if (cur !== 'USD') throw new Error('SKYFIRE_TOKEN_CURRENCY');
  const amountUsd = Number(claims.amount ?? claims.amt ?? claims.value ?? claims.val);
  if (!(amountUsd >= minUsd)) throw new Error(`SKYFIRE_TOKEN_AMOUNT: ${amountUsd} < ${minUsd} USD`);
  if (!/^[A-Za-z0-9-]{8,200}$/.test(String(claims.jti || ''))) throw new Error('SKYFIRE_TOKEN_JTI');
  return { claims, amountUsd, orderId: `sky_${claims.jti}` };
}

export function tokenExpiry(claims) { return claims.exp * 1000; }

export async function chargeToken(token, amountUsd, { apiKey, fetchImpl = fetch } = {}) {
  if (!apiKey) return { ok: false, error: 'SKYFIRE_API_KEY_MISSING' };
  const res = await fetchImpl(`${API}/api/v1/tokens/charge`, {
    method: 'POST', headers: { 'skyfire-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, chargeAmount: String(amountUsd) }), signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, status: res.status, error: String(body?.message || body?.code || `HTTP_${res.status}`).slice(0, 200) };
  return { ok: true, amountCharged: body?.amountCharged ?? null, remainingBalance: body?.remainingBalance ?? null };
}
