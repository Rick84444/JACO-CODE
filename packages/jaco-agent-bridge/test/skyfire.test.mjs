import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPayToken, chargeToken, tokenExpiry, resetJwksCache } from '../src/skyfire.mjs';

const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
const jwksFetch = async () => new Response(JSON.stringify({ keys: [jwk] }));
const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = Date.parse('2026-10-02T20:00:00Z');
const sign = async claims => {
  const h = enc({ alg: 'ES256', typ: 'kya-pay+jwt', kid: 'k1' });
  const p = enc({ iss: 'https://app.skyfire.xyz', env: 'production', iat: now / 1000 - 10, exp: now / 1000 + 600, jti: 'tok-1234-abcd', ssi: 'svc_a', sub: 'buyer-9', amount: '9', cur: 'USD', ...claims });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${Buffer.from(sig).toString('base64url')}`;
};

test('verifyPayToken accepts a valid token for the expected seller', async () => {
  resetJwksCache();
  const r = await verifyPayToken(await sign({}), { fetchImpl: jwksFetch, now, minUsd: 9, expectedSellerId: 'svc_a' });
  assert.deepEqual([r.amountUsd, r.orderId, tokenExpiry(r.claims)], [9, 'sky_tok-1234-abcd', (now / 1000 + 600) * 1000]);
});

test('verifyPayToken rejects a token for another seller', async () => {
  resetJwksCache();
  await assert.rejects(verifyPayToken(await sign({ ssi: 'svc_a' }), { fetchImpl: jwksFetch, now, minUsd: 9, expectedSellerId: 'svc_b' }), /SKYFIRE_TOKEN_SELLER/);
});

test('verifyPayToken rejects a bad signature and an omitted minimum fails closed', async () => {
  resetJwksCache();
  const t = await sign({});
  const bad = t.slice(0, -2) + (t.endsWith('AA') ? 'BB' : 'AA');
  await assert.rejects(verifyPayToken(bad, { fetchImpl: jwksFetch, now, minUsd: 9, expectedSellerId: 'svc_a' }), /SIGNATURE|MALFORMED/);
  await assert.rejects(verifyPayToken(t, { fetchImpl: jwksFetch, now, expectedSellerId: 'svc_a' }), /AMOUNT/);
});

test('chargeToken uses the explicit key', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = init.headers['skyfire-api-key']; return new Response(JSON.stringify({ amountCharged: '9' })); };
  const r = await chargeToken('tok', 9, { apiKey: 'test-key-generated', fetchImpl });
  assert.equal(seen, 'test-key-generated');
  assert.equal(r.ok, true);
  assert.deepEqual(await chargeToken('tok', 9, { fetchImpl }), { ok: false, error: 'SKYFIRE_API_KEY_MISSING' });
});
