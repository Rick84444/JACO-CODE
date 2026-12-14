import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { encryptPayload, vapidHeader, validateSubscription, sendPush, pushConfigured, PUSH_KINDS } from '../../site/jacocode.com/push.mjs';
import { JacoLinkRoom } from '../../site/jacocode.com/link.mjs';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';

const b64u = bytes => Buffer.from(bytes).toString('base64url');
const unb = text => new Uint8Array(Buffer.from(text, 'base64url'));
const ecdh = { name: 'ECDH', namedCurve: 'P-256' };
async function receiver() {
  const pair = await crypto.subtle.generateKey(ecdh, true, ['deriveBits']);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pair, p256dh: b64u(publicKey), auth: b64u(auth), publicKey, authBytes: auth };
}
// Independent receiver side of RFC 8291 section 3.4 (decrypt), written from the spec, not from the sender code.
async function decrypt(body, ua) {
  const salt = body.slice(0, 16), rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0), idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen), cipher = body.slice(21 + idlen);
  assert.equal(rs, 4096); assert.equal(idlen, 65);
  const peer = await crypto.subtle.importKey('raw', asPublic, ecdh, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, ua.pair.privateKey, 256));
  const hk = async (s, ikm, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info },
    await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
  const e = t => new TextEncoder().encode(t);
  const info = new Uint8Array([...e('WebPush: info\0'), ...ua.publicKey, ...asPublic]);
  const ikm = await hk(ua.authBytes, secret, info, 32);
  const cek = await hk(salt, ikm, e('Content-Encoding: aes128gcm\0'), 16), nonce = await hk(salt, ikm, e('Content-Encoding: nonce\0'), 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), cipher));
  assert.equal(plain.at(-1), 2, 'last-record delimiter');
  return new TextDecoder().decode(plain.slice(0, -1));
}
async function vapidKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return { pair, env: { LINK_VAPID_PUBLIC: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)), LINK_VAPID_PRIVATE: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)) } };
}
const endpoint = 'https://fcm.googleapis.com/fcm/send/abc123';

test('push messages are encrypted so only the phone can read them', async () => {
  const ua = await receiver();
  const body = await encryptPayload('{"title":"hello åäö"}', { p256dh: ua.p256dh, auth: ua.auth });
  assert.equal(await decrypt(body, ua), '{"title":"hello åäö"}');
  const again = await encryptPayload('x', { p256dh: ua.p256dh, auth: ua.auth });
  assert.notDeepEqual(body.slice(0, 16), again.slice(0, 16), 'fresh salt per message');
  await assert.rejects(encryptPayload('x'.repeat(5000), { p256dh: ua.p256dh, auth: ua.auth }), /PUSH_PAYLOAD_TOO_LARGE/);
});

test('VAPID header carries a verifiable ES256 token for the push service origin', async () => {
  const { pair, env } = await vapidKeys();
  const header = await vapidHeader(endpoint, env, 1_800_000_000_000);
  const [, t, k] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, env.LINK_VAPID_PUBLIC);
  const [h, c, sig] = t.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(c, 'base64url')), { aud: 'https://fcm.googleapis.com', exp: 1_800_000_000 + 43200, sub: 'https://jacocode.com' });
  assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, unb(sig), new TextEncoder().encode(h + '.' + c)), true);
});

test('only real push services and well-formed keys are accepted', async () => {
  const ua = await receiver();
  const keys = { p256dh: ua.p256dh, auth: ua.auth };
  assert.equal(validateSubscription({ endpoint, keys }).ok, true);
  for (const bad of ['https://evil.example/x', 'http://fcm.googleapis.com/x', 'https://169.254.169.254/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x'])
    assert.equal(validateSubscription({ endpoint: bad, keys }).ok, false, bad);
  assert.equal(validateSubscription({ endpoint, keys: { p256dh: 'AAAA', auth: ua.auth } }).ok, false);
  assert.equal(validateSubscription({ endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/x', keys }).ok, true);
});

test('sendPush posts an encrypted generic message and reports the status', async () => {
  const ua = await receiver(), { env } = await vapidKeys();
  let seen;
  const status = await sendPush({ endpoint, keys: { p256dh: ua.p256dh, auth: ua.auth } }, 'DECISION_NEEDED', env, { fetchImpl: async (url, init) => { seen = { url, init }; return { status: 201 }; } });
  assert.equal(status, 201);
  assert.equal(seen.url, endpoint);
  assert.equal(seen.init.headers['content-encoding'], 'aes128gcm');
  assert.match(seen.init.headers.authorization, /^vapid t=/);
  const message = JSON.parse(await decrypt(new Uint8Array(seen.init.body), ua));
  assert.deepEqual(message, { kind: 'DECISION_NEEDED', ...PUSH_KINDS.DECISION_NEEDED });
  await assert.rejects(sendPush({ endpoint, keys: { p256dh: ua.p256dh, auth: ua.auth } }, 'MADE_UP', env), /PUSH_NOT_AVAILABLE/);
  assert.equal(pushConfigured({}), false);
});

class Store {
  constructor() { this.data = new Map(); }
  get(k) { return Promise.resolve(this.data.get(k)); }
  put(k, v) { this.data.set(k, v); return Promise.resolve(); }
  delete(k) { this.data.delete(k); return Promise.resolve(); }
  setAlarm() { return Promise.resolve(); }
  transaction(fn) { return Promise.resolve(fn(this)); }
  list({ prefix } = {}) { return Promise.resolve(new Map([...this.data].filter(([k]) => k.startsWith(prefix || '')))); }
}
class Socket {
  constructor(role, deviceId = null) { this.attachment = { role, deviceId, sessionId: role + '-s', pending: [], expiresAt: Date.now() + 1e9 }; this.sent = []; }
  deserializeAttachment() { return this.attachment; }
  serializeAttachment(v) { this.attachment = structuredClone(v); }
  send(v) { this.sent.push(JSON.parse(v)); }
  close() {}
}

test('room stores up to five phones, pushes a generic message once a minute and forgets dead subscriptions', async () => {
  const { env } = await vapidKeys(), storage = new Store(), sockets = [];
  const room = new JacoLinkRoom({ storage, getWebSockets: () => sockets }, env);
  const subscribe = async (n, ua) => (await room.fetch(new Request('https://internal/push-subscribe', { method: 'POST',
    body: JSON.stringify({ subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/dev${n}`, keys: { p256dh: ua.p256dh, auth: ua.auth } } }) }))).status;
  const phones = [];
  for (let n = 1; n <= 5; n++) { const ua = await receiver(); phones.push(ua); assert.equal(await subscribe(n, ua), 200); }
  assert.equal(await subscribe(6, await receiver()), 429);
  assert.equal(await subscribe(1, phones[0]), 200, 're-subscribing the same phone is allowed');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push(url); return { status: url.endsWith('dev2') ? 410 : 201 }; };
  try {
    await room.pushPhones('NEEDS_YOU');
    assert.equal(calls.length, 5);
    await room.pushPhones('NEEDS_YOU');
    assert.equal(calls.length, 5, 'rate limited to one per kind per minute');
    assert.equal((await storage.list({ prefix: 'push:' })).size, 4, 'the 410 subscription is dropped');
    await room.pushPhones('NOT_A_KIND');
    assert.equal(calls.length, 5);
    // A host-reported decision triggers the push; an unknown kind does not.
    const host = new Socket('host', 'abcdefghijklmnopqr');
    sockets.push(host);
    await room.webSocketMessage(host, JSON.stringify({ type: 'notify', kind: 'DECISION_NEEDED' }));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(calls.length, 9);
    await room.webSocketMessage(host, JSON.stringify({ type: 'notify', kind: 'SHELL' }));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(calls.length, 9);
  } finally { globalThis.fetch = realFetch; }
});

test('host notifies only about decisions that appeared after it connected', async () => {
  const websocket = Object.assign(new EventEmitter(), { readyState: 1, sent: [], send(v) { this.sent.push(JSON.parse(v)); }, close() {} });
  let items = [{ id: 'old-1' }], tick;
  const os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-push-')), file = path.join(dir, 'host.json');
  fs.writeFileSync(file, JSON.stringify({ hostToken: 'x'.repeat(100), deviceId: 'abcdefghijklmnopqr' }));
  const realSet = globalThis.setInterval;
  globalThis.setInterval = fn => { tick = fn; return { unref() {} }; };
  const host = createJacoLinkHost({ file, websocketFactory: () => websocket, schedule: () => 1, cancel() {},
    fetchImpl: async url => { assert.match(url, /\/api\/aura\/workbench\/approvals$/); return { text: async () => JSON.stringify({ success: true, items }) }; } });
  try {
    host.resume(); websocket.emit('open');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(websocket.sent.filter(m => m.type === 'notify').length, 0, 'already pending decisions are not announced');
    items = [{ id: 'old-1' }, { id: 'new-2' }];
    await tick(); await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(websocket.sent.filter(m => m.type === 'notify'), [{ type: 'notify', kind: 'DECISION_NEEDED' }]);
    await tick(); await new Promise(r => setTimeout(r, 10));
    assert.equal(websocket.sent.filter(m => m.type === 'notify').length, 1, 'the same decision is not announced twice');
  } finally { globalThis.setInterval = realSet; host.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('service worker never caches the account API and notifications stay generic', () => {
  const sw = fs.readFileSync('site/jacocode.com/public/link/sw.js', 'utf8');
  assert.match(sw, /url\.pathname\.startsWith\('\/link\/v1\/'\)/);
  assert.match(sw, /\/link\/ws/);
  assert.match(sw, /data\.url\.startsWith\('\/link\/'\)/, 'a push cannot send the phone to another site');
  const manifest = JSON.parse(fs.readFileSync('site/jacocode.com/public/link/manifest.webmanifest', 'utf8'));
  assert.equal(manifest.scope, '/link/');
});
