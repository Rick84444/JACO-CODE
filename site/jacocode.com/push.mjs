// Web Push for JACO Remote: VAPID (RFC 8292) and aes128gcm message encryption (RFC 8291 / RFC 8188) on WebCrypto,
// so the Cloudflare worker needs no dependency. Messages carry only a generic title; no mission text, file names
// or other private data ever leave the account room. Keys come from worker secrets, never from the repository.
const enc = new TextEncoder();
export const PUSH_HOSTS = /^(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com)$/;
export const PUSH_KINDS = Object.freeze({
  DECISION_NEEDED: { title: 'Aura needs your decision', body: 'Open JACO Remote to review it.', url: '/link/remote.html#decisions' },
  MISSION_DONE: { title: 'Aura finished a mission', body: 'Open JACO Remote to see the result.', url: '/link/remote.html#plan' },
  NEEDS_YOU: { title: 'Aura needs you', body: 'Open JACO Remote.', url: '/link/remote.html' },
});
const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = text => Uint8Array.from(atob(String(text).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

export function validateSubscription(value) {
  try {
    const url = new URL(value?.endpoint);
    if (url.protocol !== 'https:' || url.port || url.username || !PUSH_HOSTS.test(url.hostname) || value.endpoint.length > 600) return { ok: false };
    const p256dh = unb64(value.keys?.p256dh), auth = unb64(value.keys?.auth);
    if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) return { ok: false };
    return { ok: true, subscription: { endpoint: value.endpoint, keys: { p256dh: value.keys.p256dh, auth: value.keys.auth } } };
  } catch { return { ok: false }; }
}

const hkdf = async (salt, ikm, info, bytes) => {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
};
// One aes128gcm record (RFC 8188) holding the whole payload, keyed per RFC 8291.
export async function encryptPayload(payload, { p256dh, auth }, { keyPair, salt = crypto.getRandomValues(new Uint8Array(16)) } = {}) {
  const uaPublic = unb64(p256dh), authSecret = unb64(auth);
  const pair = keyPair || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, pair.privateKey, 256));
  const ikm = await hkdf(authSecret, secret, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const data = concat(typeof payload === 'string' ? enc.encode(payload) : payload, Uint8Array.of(2)); // 0x02 = last record
  if (data.length > 4096 - 17) throw Error('PUSH_PAYLOAD_TOO_LARGE');
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, data));
  const header = concat(salt, Uint8Array.of(0, 0, 16, 0), Uint8Array.of(65), asPublic);
  return concat(header, cipher);
}

export async function vapidHeader(endpoint, env, now = Date.now()) {
  const jwk = JSON.parse(env.LINK_VAPID_PRIVATE);
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'https://jacocode.com' })));
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + claims)));
  return `vapid t=${head}.${claims}.${b64u(signature)}, k=${env.LINK_VAPID_PUBLIC}`;
}
export const pushConfigured = env => Boolean(env?.LINK_VAPID_PUBLIC && env?.LINK_VAPID_PRIVATE);

// Returns the push service status. 404 and 410 mean the subscription is gone and should be forgotten.
export async function sendPush(subscription, kind, env, { fetchImpl = fetch, now = Date.now() } = {}) {
  const message = PUSH_KINDS[kind];
  if (!message || !pushConfigured(env)) throw Error('PUSH_NOT_AVAILABLE');
  const valid = validateSubscription(subscription);
  if (!valid.ok) throw Error('PUSH_SUBSCRIPTION_INVALID');
  const body = await encryptPayload(JSON.stringify({ kind, ...message }), valid.subscription.keys);
  const response = await fetchImpl(valid.subscription.endpoint, {
    method: 'POST', redirect: 'error', body,
    headers: { authorization: await vapidHeader(valid.subscription.endpoint, env, now), 'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream', ttl: '3600', urgency: 'normal' },
  });
  return response.status;
}
