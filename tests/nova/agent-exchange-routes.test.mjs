// JACO Agent Exchange public routes (site/jacocode.com/exchange.mjs) through the real worker entry point.
// Plain Node: fake Durable Object namespaces around the real classes, stubbed Skyfire, keys generated at runtime.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cardHash, passFeeUsd } from '../../packages/jaco-agent-bridge/src/protocol.mjs';
import { signProviderToken, verifyProviderToken } from '../../site/jacocode.com/exchange-ledger.mjs';
import { JacoExchangeLedger, JacoExchangeProvider, JacoExchangeDirectory } from '../../site/jacocode.com/exchange-objects.mjs';
import { JacoLinkPairing, verifyHostTicket } from '../../site/jacocode.com/link.mjs';
import { safeAuthReturn } from '../../site/jacocode.com/auth.mjs';
import worker from '../../site/jacocode.com/worker.mjs';

const ORIGIN = 'https://jacocode.com';
const enc = new TextEncoder();
const randomKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
const b64u = (b) => Buffer.from(b).toString('base64url');
async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text))));
}
// Same wire format as link.mjs signTicket and auth.mjs seal (both HMAC-SHA256 over a base64url JSON body).
async function signed(claims, secret) { const body = b64u(enc.encode(JSON.stringify(claims))); return body + '.' + await hmac(secret, body); }
const now = () => Math.floor(Date.now() / 1000);
const hostToken = (sub, secret, over = {}) =>
  signed({ aud: 'jaco-link', role: 'host', sub, did: 'device-code-000000001', iat: now(), exp: now() + 3600, ...over }, secret);
const sessionCookie = async (sub, secret) => 'jaco_session=' + await signed({ sub, email: sub + '@example.test', name: sub, exp: now() + 3600 }, secret);

class Store {
  constructor() { this.data = new Map(); this.alarmAt = null; this.chain = Promise.resolve(); }
  get(k) { return Promise.resolve(structuredClone(this.data.get(k))); }
  put(k, v) { this.data.set(k, structuredClone(v)); return Promise.resolve(); }
  delete(k) { return Promise.resolve(this.data.delete(k)); }
  deleteAll() { this.data.clear(); return Promise.resolve(); }
  setAlarm(at) { this.alarmAt = at; return Promise.resolve(); }
  getAlarm() { return Promise.resolve(this.alarmAt); }
  deleteAlarm() { this.alarmAt = null; return Promise.resolve(); }
  list({ prefix = '' } = {}) { return Promise.resolve(new Map([...this.data].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)]))); }
  transaction(fn) { const run = this.chain.then(() => fn(this)); this.chain = run.catch(() => {}); return run; }
}
class Socket {
  constructor(a) { this.attachment = structuredClone(a); this.sent = []; this.closed = null; }
  deserializeAttachment() { return this.attachment; }
  serializeAttachment(v) { this.attachment = structuredClone(v); }
  send(v) { if (this.closed) throw new Error('closed'); this.sent.push(JSON.parse(v)); }
  close(code, reason) { this.closed = { code, reason }; }
}
function namespace(Cls, world) {
  const objects = new Map();
  const open = (name) => {
    if (!objects.has(name)) {
      const storage = new Store(), sockets = [], seen = [];
      const ctx = {
        storage, getWebSockets: () => sockets.filter((s) => !s.closed),
        // Node's Response cannot carry 101; the classes accept this adapter hook (as JacoLinkRoom does).
        upgrade: (attachment) => { sockets.push(new Socket(attachment)); return new Response(null, { status: 204 }); },
      };
      const inst = new Cls(ctx, world.env);
      inst.skyfire = world.skyfire;
      objects.set(name, { inst, storage, sockets, seen });
    }
    return objects.get(name);
  };
  return {
    open, names: () => [...objects.keys()],
    idFromName: (name) => name,
    get: (id) => ({ fetch: (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      open(id).seen.push(req);
      return open(id).inst.fetch(req);
    } }),
  };
}
let jti = 0;
const tok = (claims) => 'stub.' + JSON.stringify({ jti: 'jti-' + (++jti), ...claims });
const skyfire = {
  async verify(token, { minUsd, expectedSellerId, now: at }) {
    const c = JSON.parse(String(token).slice(5));
    if (c.ssi !== expectedSellerId || !(Number(c.amount) >= minUsd) || c.exp * 1000 <= at) throw new Error('SKYFIRE_TOKEN_INVALID');
    return { claims: c, amountUsd: Number(c.amount), orderId: 'sky_' + c.jti };
  },
  async charge(_token, amountUsd) { return { ok: true, amountCharged: String(amountUsd) }; },
};
function makeWorld(over = {}) {
  const world = { skyfire };
  world.env = {
    EXCHANGE_ENABLED: '1', EXCHANGE_SIGNING_KEY: randomKey(), EXCHANGE_INVITES: 'cust-a,cust-b,dev-1',
    JACO_SKYFIRE_SERVICE_ID: 'jaco-service-test', JACO_SKYFIRE_API_KEY: 'placeholder-not-a-key',
    LINK_SIGNING_KEY: randomKey(), SESSION_SECRET: randomKey(),
    ASSETS: { fetch: async () => new Response('asset', { headers: { 'content-type': 'text/plain' } }) },
    ...over,
  };
  world.env.EXCHANGE_LEDGERS = namespace(JacoExchangeLedger, world);
  world.env.EXCHANGE_PROVIDERS = namespace(JacoExchangeProvider, world);
  world.env.EXCHANGE_DIRECTORY = namespace(JacoExchangeDirectory, world);
  world.env.LINK_PAIRINGS = namespace(JacoLinkPairing, world);
  return world;
}
const call = (w, path, init = {}) => worker.fetch(new Request(ORIGIN + path, init), w.env);
const bearer = (t, extra = {}) => ({ authorization: 'Bearer ' + t, ...extra });

const AGENT = 'agent-route-0001';
const CARD = {
  name: 'Readme summarizer', description: 'Summarizes a repository README.', version: '1.0.0',
  skills: [{ id: 'summarize', name: 'Summarize', tags: ['docs'] }],
  jaco: { pricing: { model: 'fixed', amountUsd: 2 }, accepts: ['skyfire'], latencySeconds: 60,
    provider: { displayName: 'Test developer', sellerServiceId: 'seller-dev-1' } },
};
async function connectProvider(w) {
  const token = await signProviderToken('dev-1', AGENT, w.env.EXCHANGE_SIGNING_KEY);
  const res = await call(w, '/exchange/ws?role=provider', { headers: bearer(token, { upgrade: 'websocket' }) });
  assert.equal(res.status, 204);
  const p = w.env.EXCHANGE_PROVIDERS.open('agent:' + AGENT);
  const ws = p.sockets.at(-1);
  const hash = await cardHash(CARD);
  await p.inst.webSocketMessage(ws, JSON.stringify({ type: 'provider_hello', agentId: AGENT, cardHash: hash, card: CARD }));
  assert.equal(ws.sent.at(-1).type, 'provider_ready');
  return { ws, hash };
}
function offerBody(hash, over = {}) {
  const deadline = Date.now() + 10 * 60_000, exp = Math.floor(deadline / 1000) + 3600;
  return { requestId: 'req-route-1', cardHash: hash, task: 'Summarize the README of the demo repository.', deadline,
    passToken: tok({ ssi: 'jaco-service-test', amount: passFeeUsd(2), exp }), jobToken: tok({ ssi: 'seller-dev-1', amount: 2, exp }), ...over };
}

const ROUTES = [
  ['POST', '/exchange/v1/provider/start'], ['GET', '/exchange/v1/provider/poll?code=abcdefghijklmnopqrstuvwx'],
  ['POST', '/exchange/v1/provider/claim'], ['GET', '/exchange/v1/cards'], ['POST', '/exchange/v1/offers'],
  ['GET', '/exchange/v1/offers/offer-1'], ['POST', '/exchange/v1/offers/offer-1/delivered'], ['GET', '/exchange/ws?role=provider'],
];

test('routes answer EXCHANGE_NOT_ENABLED (503) when flag off', async () => {
  for (const flag of [undefined, '0', 'true']) {
    const w = makeWorld({ EXCHANGE_ENABLED: flag });
    for (const [method, path] of ROUTES) {
      const res = await call(w, path, { method, headers: path.includes('/ws') ? { upgrade: 'websocket' } : {} });
      assert.equal(res.status, 503, path);
      assert.equal((await res.json()).error, 'EXCHANGE_NOT_ENABLED', path);
    }
    // Nothing was allocated while the flag is off.
    assert.deepEqual(w.env.LINK_PAIRINGS.names(), []);
  }
});

test('missing secrets answer EXCHANGE_NOT_CONFIGURED (503)', async () => {
  for (const missing of ['EXCHANGE_SIGNING_KEY', 'EXCHANGE_INVITES', 'JACO_SKYFIRE_API_KEY', 'JACO_SKYFIRE_SERVICE_ID',
    'LINK_SIGNING_KEY', 'SESSION_SECRET', 'EXCHANGE_LEDGERS', 'EXCHANGE_PROVIDERS', 'EXCHANGE_DIRECTORY', 'LINK_PAIRINGS']) {
    const w = makeWorld();
    delete w.env[missing];
    for (const [method, path] of ROUTES) {
      const res = await call(w, path, { method, headers: path.includes('/ws') ? { upgrade: 'websocket' } : {} });
      assert.equal(res.status, 503, missing + ' ' + path);
      assert.equal((await res.json()).error, 'EXCHANGE_NOT_CONFIGURED', missing + ' ' + path);
    }
  }
});

test('host token for account A cannot read offer of account B', async () => {
  const w = makeWorld();
  const { hash } = await connectProvider(w);
  const tokA = await hostToken('cust-a', w.env.LINK_SIGNING_KEY), tokB = await hostToken('cust-b', w.env.LINK_SIGNING_KEY);
  // A tries to file the offer under B's identity: the body's customerSub is ignored, the token sub wins.
  const created = await call(w, '/exchange/v1/offers', { method: 'POST', headers: bearer(tokA, { 'content-type': 'application/json' }),
    body: JSON.stringify(offerBody(hash, { customerSub: 'cust-b' })) });
  assert.equal(created.status, 201);
  const offer = await created.json();
  assert.equal(offer.state, 'ROUTED');
  assert.ok(!w.env.EXCHANGE_LEDGERS.names().includes('ledger:cust-b'), 'nothing reached ledger:cust-b');
  assert.equal(await w.env.EXCHANGE_LEDGERS.open('ledger:cust-a').storage.get('owner'), 'cust-a');

  const mine = await call(w, '/exchange/v1/offers/' + offer.offerId, { headers: bearer(tokA) });
  assert.equal(mine.status, 200);
  assert.equal((await mine.json()).offerId, offer.offerId);
  const theirs = await call(w, '/exchange/v1/offers/' + offer.offerId, { headers: bearer(tokB) });
  assert.equal(theirs.status, 404);
  assert.equal((await theirs.json()).error, 'OFFER_NOT_FOUND');
  const ack = await call(w, '/exchange/v1/offers/' + offer.offerId + '/delivered', { method: 'POST', headers: bearer(tokB) });
  assert.equal(ack.status, 404);
  // Only the two verified subs ever selected a ledger.
  assert.deepEqual(w.env.EXCHANGE_LEDGERS.names().sort(), ['ledger:cust-a', 'ledger:cust-b']);
  assert.equal(await w.env.EXCHANGE_LEDGERS.open('ledger:cust-b').storage.get('owner'), undefined);

  // Invalid, foreign-key, expired and non-host tokens are refused before any ledger is selected.
  for (const bad of ['', 'garbage', await hostToken('cust-a', randomKey()), await hostToken('cust-a', w.env.LINK_SIGNING_KEY, { exp: now() - 5 }),
    await hostToken('cust-a', w.env.LINK_SIGNING_KEY, { role: 'phone' }), await signProviderToken('cust-a', AGENT, w.env.EXCHANGE_SIGNING_KEY)]) {
    const res = await call(w, '/exchange/v1/cards', { headers: bearer(bad) });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error, 'HOST_TOKEN_INVALID');
  }
  // A valid host token of an account not on the invite list is refused.
  const outsider = await call(w, '/exchange/v1/offers', { method: 'POST', headers: bearer(await hostToken('cust-x', w.env.LINK_SIGNING_KEY)),
    body: JSON.stringify(offerBody(hash, { requestId: 'req-x' })) });
  assert.equal(outsider.status, 403);
  assert.equal((await outsider.json()).error, 'EXCHANGE_NOT_INVITED');
  assert.ok(!w.env.EXCHANGE_LEDGERS.names().includes('ledger:cust-x'));

  const cards = await call(w, '/exchange/v1/cards', { headers: bearer(tokB) });
  assert.equal(cards.status, 200);
  const listed = await cards.json();
  const list = listed.cards;
  assert.equal(list.length, 1);
  assert.equal(list[0].cardHash, hash);
  // The customer runtime needs JACO's seller service to mint the pass (fee) token.
  assert.equal(listed.passSellerServiceId, 'jaco-service-test');
});

test('provider claim requires same-origin signed-in invited session', async () => {
  const w = makeWorld();
  const started = await call(w, '/exchange/v1/provider/start', { method: 'POST', headers: { 'cf-connecting-ip': '198.51.100.7' } });
  assert.equal(started.status, 200);
  const s = await started.json();
  assert.match(s.code, /^[A-Za-z0-9_-]{18,28}$/);
  assert.equal(s.expiresIn, 600);
  assert.equal(s.approvalUrl, ORIGIN + '/link/provider.html?code=' + s.code);
  // Distinct names inside the shared Link pairing namespace.
  assert.ok(w.env.LINK_PAIRINGS.names().includes('xpair:' + s.code));
  assert.ok(w.env.LINK_PAIRINGS.names().some((n) => n.startsWith('xquota:ip:')));
  assert.ok(!w.env.LINK_PAIRINGS.names().some((n) => n.startsWith('pair:') || n.startsWith('quota:')));

  const poll = () => call(w, '/exchange/v1/provider/poll?code=' + s.code, { headers: bearer(s.pollToken) });
  assert.deepEqual(await (await poll()).json(), { status: 'PENDING' });
  assert.equal((await call(w, '/exchange/v1/provider/poll?code=' + s.code, { headers: bearer('wrong-token') })).status, 401);
  assert.equal((await call(w, '/exchange/v1/provider/poll?code=' + s.code)).status, 401);

  const body = JSON.stringify({ code: s.code });
  const json = { 'content-type': 'application/json' };
  const anon = await call(w, '/exchange/v1/provider/claim', { method: 'POST', headers: { ...json, origin: ORIGIN }, body });
  assert.equal(anon.status, 401);
  assert.equal((await anon.json()).error, 'ACCOUNT_LOGIN_REQUIRED');
  const forged = await call(w, '/exchange/v1/provider/claim', { method: 'POST', body,
    headers: { ...json, origin: ORIGIN, cookie: 'jaco_session=' + await signed({ sub: 'dev-1', exp: now() + 3600 }, randomKey()) } });
  assert.equal(forged.status, 401);
  const devCookie = await sessionCookie('dev-1', w.env.SESSION_SECRET);
  for (const origin of [undefined, 'https://evil.example', 'https://www.jacocode.com']) {
    const res = await call(w, '/exchange/v1/provider/claim', { method: 'POST', body, headers: { ...json, cookie: devCookie, ...(origin ? { origin } : {}) } });
    assert.equal(res.status, 403, String(origin));
    assert.equal((await res.json()).error, 'ORIGIN_DENIED');
  }
  const uninvited = await call(w, '/exchange/v1/provider/claim', { method: 'POST', body,
    headers: { ...json, origin: ORIGIN, cookie: await sessionCookie('dev-x', w.env.SESSION_SECRET) } });
  assert.equal(uninvited.status, 403);
  assert.equal((await uninvited.json()).error, 'EXCHANGE_NOT_INVITED');
  assert.deepEqual(await (await poll()).json(), { status: 'PENDING' }, 'refused claims leave the code unclaimed');

  const me = await call(w, '/exchange/v1/me', { headers: { cookie: devCookie } });
  assert.deepEqual(await me.json(), { signedIn: true, email: 'dev-1@example.test', name: 'dev-1', invited: true });

  const ok = await call(w, '/exchange/v1/provider/claim', { method: 'POST', body, headers: { ...json, origin: ORIGIN, cookie: devCookie } });
  assert.equal(ok.status, 200);
  const { agentId } = await ok.json();
  assert.match(agentId, /^[A-Za-z0-9_-]{18,28}$/);
  const again = await call(w, '/exchange/v1/provider/claim', { method: 'POST', body, headers: { ...json, origin: ORIGIN, cookie: devCookie } });
  assert.equal(again.status, 409);

  const approved = await (await poll()).json();
  assert.equal(approved.status, 'APPROVED');
  assert.equal(approved.agentId, agentId);
  const claims = await verifyProviderToken(approved.providerToken, w.env.EXCHANGE_SIGNING_KEY);
  assert.equal(claims.sub, 'dev-1');
  assert.equal(claims.agentId, agentId);
  // The provider token is handed out once.
  const twice = await poll();
  assert.equal(twice.status, 410);
  assert.equal(JSON.stringify(await twice.json()).includes(approved.providerToken), false);

  // A JACO Link pairing code cannot be approved as an exchange provider (separate pairing names).
  const linkCode = 'linkcodeAAAAAAAAAAAAAAAA';
  await w.env.LINK_PAIRINGS.get('pair:' + linkCode).fetch('https://internal/start', { method: 'POST', body: JSON.stringify({ hash: 'h', until: Date.now() + 60_000 }) });
  const cross = await call(w, '/exchange/v1/provider/claim', { method: 'POST', body: JSON.stringify({ code: linkCode }), headers: { ...json, origin: ORIGIN, cookie: devCookie } });
  assert.equal(cross.status, 409);
});

test('provider socket identity comes only from a verified provider token', async () => {
  const w = makeWorld();
  const p = () => w.env.EXCHANGE_PROVIDERS;
  const spoof = { upgrade: 'websocket', 'x-jaco-exchange-agent': AGENT, 'x-jaco-exchange-sub': 'dev-1', 'x-jaco-exchange-token-exp': String(now() + 9999) };
  const none = await call(w, '/exchange/ws?role=provider', { headers: spoof });
  assert.equal(none.status, 401);
  assert.equal((await none.json()).error, 'PROVIDER_TOKEN_INVALID');
  const hostTok = await hostToken('dev-1', w.env.LINK_SIGNING_KEY);
  assert.equal((await call(w, '/exchange/ws?role=provider', { headers: { ...spoof, authorization: 'Bearer ' + hostTok } })).status, 401);
  assert.deepEqual(p().names(), []);
  const token = await signProviderToken('dev-1', AGENT, w.env.EXCHANGE_SIGNING_KEY);
  assert.equal((await call(w, '/exchange/ws?role=provider', { headers: { authorization: 'Bearer ' + token } })).status, 426);
  assert.equal((await call(w, '/exchange/ws?role=host', { headers: { authorization: 'Bearer ' + token, upgrade: 'websocket' } })).status, 404);
  // A valid token with forged internal headers: the worker overwrites them from the token.
  const res = await call(w, '/exchange/ws?role=provider', { headers: { ...spoof, 'x-jaco-exchange-sub': 'cust-a', 'x-jaco-exchange-agent': 'agent-other-01',
    authorization: 'Bearer ' + token } });
  assert.equal(res.status, 204);
  assert.deepEqual(p().names(), ['agent:' + AGENT]);
  const seen = p().open('agent:' + AGENT).seen.at(-1);
  assert.equal(seen.headers.get('x-jaco-exchange-sub'), 'dev-1');
  assert.equal(seen.headers.get('x-jaco-exchange-agent'), AGENT);
  assert.equal(seen.headers.get('authorization'), null, 'the provider token is not forwarded');
  assert.equal(p().open('agent:' + AGENT).sockets.at(-1).attachment.sub, 'dev-1');
  // An account removed from the invite list can no longer connect its agent.
  w.env.EXCHANGE_INVITES = 'cust-a';
  assert.equal((await call(w, '/exchange/ws?role=provider', { headers: { authorization: 'Bearer ' + token, upgrade: 'websocket' } })).status, 403);
});

test('health reports exchange state', async () => {
  for (const [flag, state] of [[undefined, 'DISABLED'], ['0', 'DISABLED'], ['1', 'ENABLED']]) {
    const res = await worker.fetch(new Request(ORIGIN + '/health'), flag === undefined ? {} : { EXCHANGE_ENABLED: flag });
    assert.deepEqual(await res.json(), { ok: true, service: 'jaco-site', exchange: state });
  }
});

test('exchange responses carry no-store and the site security headers', async () => {
  const w = makeWorld();
  const off = makeWorld({ EXCHANGE_ENABLED: '0' });
  const responses = [
    await call(off, '/exchange/v1/cards'),
    await call(w, '/exchange/v1/cards'),
    await call(w, '/exchange/v1/cards', { headers: bearer(await hostToken('cust-a', w.env.LINK_SIGNING_KEY)) }),
    await call(w, '/exchange/v1/provider/start', { method: 'POST' }),
    await call(w, '/exchange/v1/nothing-here'),
    await call(w, '/exchange/ws?role=provider', { headers: { upgrade: 'websocket' } }),
  ];
  for (const res of responses) {
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('content-security-policy') || '', /default-src 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.ok(res.headers.get('permissions-policy'));
  }
  assert.equal(responses[4].status, 404);
  assert.equal((await responses[4].json()).error, 'EXCHANGE_ROUTE_NOT_FOUND');
});

test('provider approval page mirrors the Link pairing page', () => {
  const base = 'site/jacocode.com/public/link/';
  const html = fs.readFileSync(base + 'provider.html', 'utf8'), js = fs.readFileSync(base + 'provider.js', 'utf8');
  assert.match(html, /Godkänn agenten/);
  assert.match(html, /<script type="module" src="\/link\/provider\.js"><\/script>/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, 'no inline script (CSP script-src self)');
  assert.doesNotMatch(html, /\bstyle=|<style/, 'no inline style (CSP style-src self)');
  assert.match(js, /\/exchange\/v1\/provider\/claim/);
  assert.match(js, /\/exchange\/v1\/me/);
  assert.match(js, /credentials:'same-origin'/);
  assert.equal(safeAuthReturn('/link/provider.html?code=ABCDEFGHIJKLMNOPQRST'), '/link/provider.html?code=ABCDEFGHIJKLMNOPQRST');
  assert.equal(typeof verifyHostTicket, 'function');
});
