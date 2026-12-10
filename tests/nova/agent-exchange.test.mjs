// JACO Agent Exchange Durable Objects: offers, single fee charge on delivery, provider sockets, directory.
// Plain Node: fake storage, fake sockets, fake DO namespaces, stubbed Skyfire. Keys are generated at runtime.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardHash, passFeeUsd } from '../../packages/jaco-agent-bridge/src/protocol.mjs';
import { resetJwksCache } from '../../packages/jaco-agent-bridge/src/skyfire.mjs';
import { signProviderToken, verifyProviderToken, createOffer, deliveredAck } from '../../site/jacocode.com/exchange-ledger.mjs';
import { JacoExchangeLedger, JacoExchangeProvider, JacoExchangeDirectory } from '../../site/jacocode.com/exchange-objects.mjs';
import * as worker from '../../site/jacocode.com/worker.mjs';

const START = Date.parse('2026-12-10T12:00:00Z');
const randomKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');

class Store {
  constructor() { this.data = new Map(); this.alarmAt = null; this.chain = Promise.resolve(); }
  get(key) { return Promise.resolve(structuredClone(this.data.get(key))); }
  put(key, value) { this.data.set(key, structuredClone(value)); return Promise.resolve(); }
  delete(key) { return Promise.resolve(this.data.delete(key)); }
  deleteAll() { this.data.clear(); return Promise.resolve(); }
  setAlarm(at) { this.alarmAt = at; return Promise.resolve(); }
  getAlarm() { return Promise.resolve(this.alarmAt); }
  deleteAlarm() { this.alarmAt = null; return Promise.resolve(); }
  list({ prefix = '' } = {}) {
    return Promise.resolve(new Map([...this.data].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])));
  }
  // Durable Object transactions are serialized; model that so a check-then-reserve race is real.
  transaction(fn) { const run = this.chain.then(() => fn(this)); this.chain = run.catch(() => {}); return run; }
  dump() { return JSON.stringify([...this.data]); }
  // True when any stored key or value contains `text` (compared in its JSON-escaped form).
  holds(text) { return this.dump().includes(JSON.stringify(String(text)).slice(1, -1)); }
}
class Socket {
  constructor(attachment) { this.attachment = structuredClone(attachment); this.sent = []; this.closed = null; }
  deserializeAttachment() { return this.attachment; }
  serializeAttachment(v) { this.attachment = structuredClone(v); }
  send(v) { if (this.closed) throw new Error('closed'); this.sent.push(JSON.parse(v)); }
  close(code, reason) { this.closed = { code, reason }; }
  of(type) { return this.sent.filter((m) => m.type === type); }
}

// Stub Skyfire: tokens are 'stub.<json claims>'; verify mirrors the real seller checks.
let jti = 0;
const tok = (claims) => 'stub.' + JSON.stringify({ jti: `jti-${String(++jti).padStart(6, '0')}`, ...claims });
function stubSkyfire({ chargeImpl } = {}) {
  const calls = { verify: [], charge: [] };
  return {
    calls,
    async verify(token, { minUsd, expectedSellerId, now }) {
      calls.verify.push({ token, minUsd, expectedSellerId });
      const claims = JSON.parse(String(token).slice(5));
      if (claims.ssi !== expectedSellerId) throw new Error('SKYFIRE_TOKEN_SELLER');
      if (!(Number(claims.amount) >= minUsd)) throw new Error('SKYFIRE_TOKEN_AMOUNT');
      if (claims.exp * 1000 <= now) throw new Error('SKYFIRE_TOKEN_EXPIRED');
      return { claims, amountUsd: Number(claims.amount), orderId: `sky_${claims.jti}` };
    },
    async charge(token, amountUsd) {
      calls.charge.push({ token, amountUsd });
      return chargeImpl ? chargeImpl(token, amountUsd, calls.charge.length) : { ok: true, amountCharged: String(amountUsd) };
    },
  };
}

function namespace(Cls, world) {
  const objects = new Map();
  const open = (name) => {
    if (!objects.has(name)) {
      const storage = new Store(), sockets = [];
      const ctx = {
        storage, getWebSockets: () => sockets.filter((s) => !s.closed),
        // Test adapter for the upgrade (Node's Response cannot carry status 101), as JacoLinkRoom allows.
        upgrade: (attachment) => { sockets.push(new Socket(attachment)); return new Response(null, { status: 204 }); },
      };
      const inst = new Cls(ctx, world.env);
      inst.now = () => world.clock;
      inst.skyfire = world.skyfire;
      objects.set(name, { inst, storage, sockets });
    }
    return objects.get(name);
  };
  return {
    open,
    idFromName: (name) => name,
    get: (id) => ({ fetch: (input, init) => open(id).inst.fetch(input instanceof Request ? input : new Request(input, init)) }),
  };
}

function makeWorld({ invites = ['cust-1', 'cust-2'], skyfire = stubSkyfire() } = {}) {
  const world = { clock: START, skyfire };
  world.env = {
    EXCHANGE_ENABLED: '1', EXCHANGE_SIGNING_KEY: randomKey(), EXCHANGE_INVITES: invites.join(','),
    JACO_SKYFIRE_SERVICE_ID: 'jaco-service-test', JACO_SKYFIRE_API_KEY: 'placeholder-not-a-key',
  };
  world.env.EXCHANGE_LEDGERS = namespace(JacoExchangeLedger, world);
  world.env.EXCHANGE_PROVIDERS = namespace(JacoExchangeProvider, world);
  world.env.EXCHANGE_DIRECTORY = namespace(JacoExchangeDirectory, world);
  world.ledger = (sub = 'cust-1') => world.env.EXCHANGE_LEDGERS.open('ledger:' + sub);
  world.provider = (agentId = AGENT) => world.env.EXCHANGE_PROVIDERS.open('agent:' + agentId);
  world.directory = () => world.env.EXCHANGE_DIRECTORY.open('directory');
  return world;
}

const AGENT = 'agent-test-0001';
const makeCard = (over = {}) => ({
  name: 'Readme summarizer', description: 'Summarizes a repository README.', version: '1.0.0',
  skills: [{ id: 'summarize', name: 'Summarize', tags: ['docs'] }],
  jaco: {
    pricing: { model: 'fixed', amountUsd: 2 }, accepts: ['skyfire'], latencySeconds: 60,
    provider: { displayName: 'Test developer', sellerServiceId: 'seller-dev-1' },
  },
  ...over,
});

async function openProviderSocket(w, { agentId = AGENT, sub = 'dev-1', exp } = {}) {
  const p = w.provider(agentId);
  const res = await p.inst.fetch(new Request('https://internal/ws', { headers: {
    upgrade: 'websocket', 'x-jaco-exchange-agent': agentId, 'x-jaco-exchange-sub': sub,
    'x-jaco-exchange-token-exp': String(exp ?? Math.floor(w.clock / 1000) + 86400),
  } }));
  return { res, ws: res.status === 204 ? p.sockets.at(-1) : null, p };
}
async function connectProvider(w, opts = {}) {
  const card = opts.card || makeCard();
  const { ws, p } = await openProviderSocket(w, opts);
  const hash = await cardHash(card);
  await p.inst.webSocketMessage(ws, JSON.stringify({ type: 'provider_hello', agentId: opts.agentId || AGENT, cardHash: hash, card }));
  return { ws, p, hash, card };
}
function offerBody(w, hash, over = {}) {
  const deadline = over.deadline ?? w.clock + 10 * 60_000;
  const exp = Math.floor(deadline / 1000) + 3600;
  return {
    customerSub: 'cust-1', requestId: 'req-0001', cardHash: hash, task: 'Summarize the README of the demo repository.', deadline,
    passToken: tok({ ssi: 'jaco-service-test', amount: passFeeUsd(2), exp }),
    jobToken: tok({ ssi: 'seller-dev-1', amount: 2, exp }),
    ...over,
  };
}
async function postOffer(w, body, sub = body.customerSub) {
  const res = await w.ledger(sub).inst.fetch(new Request('https://internal/offer', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}
const getOffer = async (w, id, sub = 'cust-1') => {
  const res = await w.ledger(sub).inst.fetch(new Request('https://internal/offer/' + id));
  return { status: res.status, body: await res.json() };
};
const ack = async (w, id, sub = 'cust-1') => {
  const res = await w.ledger(sub).inst.fetch(new Request('https://internal/delivered/' + id, { method: 'POST' }));
  return { status: res.status, body: await res.json() };
};
const say = (p, ws, msg) => p.inst.webSocketMessage(ws, JSON.stringify(msg));
const receipt = () => ({ startedAt: START + 1000, finishedAt: START + 2000, exitStatus: 0 });
const OUTPUT = 'README summary: the demo repository prints hello-exchange-output-7731.';

async function acceptedOffer(w, over = {}) {
  const prov = await connectProvider(w);
  const made = await postOffer(w, offerBody(w, prov.hash, over));
  assert.equal(made.status, 201, JSON.stringify(made.body));
  await say(prov.p, prov.ws, { type: 'offer_decision', offerId: made.body.offerId, accept: true });
  return { ...prov, offerId: made.body.offerId, offer: made.body };
}
async function deliveredOffer(w, over = {}) {
  const a = await acceptedOffer(w, over);
  await say(a.p, a.ws, { type: 'job_result', offerId: a.offerId, ok: true, output: OUTPUT, receipt: receipt() });
  return a;
}

test('provider offline ends PROVIDER_OFFLINE and charges nothing', async () => {
  const w = makeWorld();
  const { p, ws, hash } = await connectProvider(w);
  await p.inst.webSocketClose(ws, 1006, 'gone', false);
  const made = await postOffer(w, offerBody(w, hash));
  assert.equal(made.body.state, 'PROVIDER_OFFLINE');
  assert.equal(w.skyfire.calls.charge.length, 0);
  assert.equal((await ack(w, made.body.offerId)).status, 409);
  assert.equal(w.skyfire.calls.charge.length, 0);
  assert.equal(await w.ledger().storage.get('tokens:' + made.body.offerId), undefined, 'terminal offers keep no raw tokens');
});

test('customer not invited is refused', async () => {
  const w = makeWorld({ invites: ['cust-2'] });
  const { hash } = await connectProvider(w);
  const made = await postOffer(w, offerBody(w, hash));
  assert.equal(made.status, 403);
  assert.equal(made.body.error, 'EXCHANGE_NOT_INVITED');
  assert.equal((await w.ledger().storage.list({ prefix: 'offer:' })).size, 0);
});

test('pass token below fee or wrong seller is refused', async () => {
  const w = makeWorld();
  const { hash, ws } = await connectProvider(w);
  const exp = Math.floor(w.clock / 1000) + 7200;
  for (const passToken of [tok({ ssi: 'jaco-service-test', amount: 0.19, exp }), tok({ ssi: 'seller-dev-1', amount: 5, exp })]) {
    const made = await postOffer(w, offerBody(w, hash, { passToken }));
    assert.equal(made.body.error, 'PASS_TOKEN_INVALID');
  }
  const wrongJob = await postOffer(w, offerBody(w, hash, { jobToken: tok({ ssi: 'jaco-service-test', amount: 2, exp }) }));
  assert.equal(wrongJob.body.error, 'JOB_TOKEN_INVALID');
  const cheapJob = await postOffer(w, offerBody(w, hash, { jobToken: tok({ ssi: 'seller-dev-1', amount: 1.99, exp }) }));
  assert.equal(cheapJob.body.error, 'JOB_TOKEN_INVALID');
  assert.equal(ws.of('offer').length, 0, 'refused offers are never routed');
  // Fee comes from the card price and the configured fee settings, not from the customer.
  const pass = w.skyfire.calls.verify.find((v) => v.expectedSellerId === 'jaco-service-test');
  assert.equal(pass.minUsd, passFeeUsd(2));
});

test('TOKEN_EXPIRES_BEFORE_DEADLINE when either token expiry < deadline', async () => {
  const w = makeWorld();
  const { hash } = await connectProvider(w);
  const deadline = w.clock + 30 * 60_000;
  const early = Math.floor(deadline / 1000) - 60;
  const late = Math.floor(deadline / 1000) + 600;
  for (const [passExp, jobExp] of [[early, late], [late, early]]) {
    const made = await postOffer(w, offerBody(w, hash, {
      deadline,
      passToken: tok({ ssi: 'jaco-service-test', amount: 0.2, exp: passExp }),
      jobToken: tok({ ssi: 'seller-dev-1', amount: 2, exp: jobExp }),
    }));
    assert.equal(made.body.error, 'TOKEN_EXPIRES_BEFORE_DEADLINE');
  }
});

test('same requestId returns the same offer', async () => {
  const w = makeWorld();
  const { hash, ws } = await connectProvider(w);
  const body = offerBody(w, hash);
  const [first, second] = await Promise.all([postOffer(w, body), postOffer(w, body)]);
  const third = await postOffer(w, body);
  assert.equal(first.body.offerId, second.body.offerId);
  assert.equal(first.body.offerId, third.body.offerId);
  assert.deepEqual([first.body.created, second.body.created, third.body.created].sort(), [false, false, true]);
  assert.equal(ws.of('offer').length, 1, 'no second routing');
  const conflict = await postOffer(w, { ...body, cardHash: 'sha256:' + 'e'.repeat(64) });
  assert.equal(conflict.body.error, 'REQUEST_ID_CONFLICT');
});

test('decline charges nothing', async () => {
  const w = makeWorld();
  const { p, ws, hash } = await connectProvider(w);
  const made = await postOffer(w, offerBody(w, hash));
  assert.equal(ws.of('offer')[0].offerId, made.body.offerId);
  assert.equal('jobToken' in ws.of('offer')[0], false, 'job token is held by JACO until delivery');
  await say(p, ws, { type: 'offer_decision', offerId: made.body.offerId, accept: false, reason: 'MANUAL_DECLINED' });
  assert.equal((await getOffer(w, made.body.offerId)).body.state, 'DECLINED');
  assert.equal((await ack(w, made.body.offerId)).body.error, 'OFFER_NOT_DELIVERED');
  assert.equal(w.skyfire.calls.charge.length, 0);
  assert.equal(await w.ledger().storage.get('tokens:' + made.body.offerId), undefined);
});

test('delivery then ack charges the fee once', async () => {
  const w = makeWorld();
  const a = await deliveredOffer(w);
  const seen = await getOffer(w, a.offerId);
  assert.equal(seen.body.state, 'DELIVERED');
  assert.equal(seen.body.result.output, OUTPUT);
  assert.match(seen.body.resultHash, /^sha256:[0-9a-f]{64}$/);
  const first = await ack(w, a.offerId);
  assert.equal(first.status, 200);
  assert.equal(first.body.state, 'SETTLED');
  assert.equal(w.skyfire.calls.charge.length, 1);
  assert.equal(w.skyfire.calls.charge[0].amountUsd, passFeeUsd(2));
  assert.equal(JSON.parse(w.skyfire.calls.charge[0].token.slice(5)).ssi, 'jaco-service-test', 'JACO charges only the pass token');
  const permit = a.ws.of('charge_permitted');
  assert.equal(permit.length, 1);
  assert.equal(permit[0].offerId, a.offerId);
  assert.equal(JSON.parse(permit[0].jobToken.slice(5)).ssi, 'seller-dev-1');
  assert.equal(permit[0].receipt.feeChargeId, first.body.feeChargeId);
  const again = await ack(w, a.offerId);
  assert.equal(again.body.state, 'SETTLED');
  assert.equal(again.body.feeChargeId, first.body.feeChargeId);
  assert.equal(w.skyfire.calls.charge.length, 1);
  const fee = await w.ledger().storage.get('fee:' + a.offerId);
  assert.equal(fee.amountUsd, passFeeUsd(2));
  assert.equal(fee.chargeId, first.body.feeChargeId);
});

test('concurrent delivery acks charge once', async () => {
  const skyfire = stubSkyfire({ chargeImpl: async (t, amountUsd) => { await new Promise((r) => setTimeout(r, 10)); return { ok: true, amountCharged: String(amountUsd) }; } });
  const w = makeWorld({ skyfire });
  const a = await deliveredOffer(w);
  const results = await Promise.all([ack(w, a.offerId), ack(w, a.offerId), ack(w, a.offerId)]);
  assert.equal(skyfire.calls.charge.length, 1);
  assert.equal(results.filter((r) => r.body.state === 'SETTLED').length >= 1, true);
  assert.equal((await getOffer(w, a.offerId)).body.state, 'SETTLED');
  assert.equal((await ack(w, a.offerId)).body.state, 'SETTLED');
  assert.equal(skyfire.calls.charge.length, 1);
});

test('Skyfire charge failure leaves DELIVERED and a later ack charges once', async () => {
  const skyfire = stubSkyfire({ chargeImpl: (t, amountUsd, n) => n === 1 ? { ok: false, status: 400, error: 'INSUFFICIENT_BALANCE' } : { ok: true, amountCharged: String(amountUsd) } });
  const w = makeWorld({ skyfire });
  const a = await deliveredOffer(w);
  const failed = await ack(w, a.offerId);
  assert.equal(failed.body.state, 'DELIVERED');
  assert.equal(failed.body.error, 'FEE_CHARGE_FAILED');
  assert.equal(await w.ledger().storage.get('fee:' + a.offerId), undefined, 'refused charge releases the reservation');
  assert.equal(a.ws.of('charge_permitted').length, 0, 'provider may not charge before the fee is charged');
  const ok = await ack(w, a.offerId);
  assert.equal(ok.body.state, 'SETTLED');
  await ack(w, a.offerId);
  assert.equal(skyfire.calls.charge.length, 2);
  assert.equal(a.ws.of('charge_permitted').length, 1);
});

test('unknown Skyfire charge outcome is never retried automatically', async () => {
  const skyfire = stubSkyfire({ chargeImpl: () => { throw new Error('network timeout'); } });
  const w = makeWorld({ skyfire });
  const a = await deliveredOffer(w);
  const first = await ack(w, a.offerId);
  assert.equal(first.body.error, 'FEE_OUTCOME_UNKNOWN');
  assert.equal(first.body.state, 'DELIVERED');
  const second = await ack(w, a.offerId);
  assert.equal(second.body.error, 'FEE_OUTCOME_UNKNOWN');
  assert.equal(skyfire.calls.charge.length, 1);
  assert.equal(a.ws.of('charge_permitted').length, 0);
});

test('socket closes after ACCEPTED → OUTCOME_UNKNOWN, no charge', async () => {
  const w = makeWorld();
  const a = await acceptedOffer(w);
  assert.equal((await getOffer(w, a.offerId)).body.state, 'ACCEPTED');
  await a.p.inst.webSocketClose(a.ws, 1006, 'lost', false);
  assert.equal((await getOffer(w, a.offerId)).body.state, 'OUTCOME_UNKNOWN');
  assert.equal((await ack(w, a.offerId)).body.error, 'OFFER_NOT_DELIVERED');
  assert.equal(w.skyfire.calls.charge.length, 0);
  assert.ok(await w.ledger().storage.get('tokens:' + a.offerId), 'tokens kept while the outcome can still resolve');
  // A delivery confirmed later, from the reconnected provider, is charged once.
  const again = await connectProvider(w);
  await say(again.p, again.ws, { type: 'job_result', offerId: a.offerId, ok: true, output: OUTPUT, receipt: receipt() });
  assert.equal((await getOffer(w, a.offerId)).body.state, 'DELIVERED');
  await ack(w, a.offerId);
  await ack(w, a.offerId);
  assert.equal(w.skyfire.calls.charge.length, 1);
});

test('provider reconnect keeps running offer', async () => {
  const w = makeWorld();
  const a = await acceptedOffer(w);
  const second = await connectProvider(w);
  assert.equal(a.ws.closed?.code, 4001, 'old socket closed');
  // The runtime reports the replaced socket's close afterwards; it must not end the running offer.
  await a.p.inst.webSocketClose(a.ws, 4001, 'Provider replaced', true);
  assert.equal((await getOffer(w, a.offerId)).body.state, 'ACCEPTED');
  const result = { type: 'job_result', offerId: a.offerId, ok: true, output: OUTPUT, receipt: receipt() };
  await say(second.p, a.ws, result); // stale socket is ignored
  assert.equal((await getOffer(w, a.offerId)).body.state, 'ACCEPTED');
  await say(second.p, second.ws, result);
  const firstHash = (await w.ledger().storage.get('offer:' + a.offerId)).resultHash;
  await say(second.p, second.ws, { ...result, output: 'a different second result' });
  const offer = await w.ledger().storage.get('offer:' + a.offerId);
  assert.equal(offer.state, 'DELIVERED');
  assert.equal(offer.resultHash, firstHash, 'result accepted once');
  assert.equal(second.ws.of('result_ack').length, 1);
  assert.equal(second.ws.of('result_rejected').length, 1);
});

test('revoked agent token is refused and cards of revoked agent are not listed', async () => {
  const w = makeWorld();
  const a = await connectProvider(w);
  const listed = async () => (await (await w.directory().inst.fetch(new Request('https://internal/cards'))).json()).cards;
  assert.equal((await listed()).length, 1);
  const r = await a.p.inst.fetch(new Request('https://internal/revoke', { method: 'POST', body: '{}' }));
  assert.equal(r.status, 200);
  assert.equal(a.ws.closed?.code, 4003);
  assert.deepEqual(await listed(), []);
  const again = await openProviderSocket(w);
  assert.equal(again.res.status, 403);
  assert.equal((await again.res.json()).error, 'AGENT_REVOKED');
  const made = await postOffer(w, offerBody(w, a.hash));
  assert.equal(made.body.error, 'CARD_NOT_FOUND');
  // Another account cannot take over an agent id.
  const other = await openProviderSocket(w, { agentId: 'agent-test-0002', sub: 'dev-1' });
  assert.equal(other.res.status, 204);
  const thief = await openProviderSocket(w, { agentId: 'agent-test-0002', sub: 'dev-2' });
  assert.equal((await thief.res.json()).error, 'AGENT_OWNER_MISMATCH');
});

test('provider token is HMAC-signed, audience-bound and expires', async () => {
  const secret = randomKey();
  const token = await signProviderToken('dev-1', AGENT, secret);
  const claims = await verifyProviderToken(token, secret);
  assert.equal(claims.sub, 'dev-1');
  assert.equal(claims.agentId, AGENT);
  assert.equal(claims.aud, 'jaco-exchange');
  assert.ok(claims.exp - claims.iat >= 89 * 86400);
  assert.equal(await verifyProviderToken(token, randomKey()), null);
  assert.equal(await verifyProviderToken(token, secret, (claims.exp + 1) * 1000), null);
  assert.equal(await verifyProviderToken(token.slice(0, -2) + 'xx', secret), null);
  assert.equal(await verifyProviderToken('garbage', secret), null);
});

test('result body is not stored', async () => {
  const w = makeWorld();
  const a = await deliveredOffer(w);
  const seen = await getOffer(w, a.offerId);
  assert.equal(seen.body.result.output, OUTPUT);
  // Held until the delivery ack, so a lost GET response does not strand paid work.
  assert.equal((await getOffer(w, a.offerId)).body.result.output, OUTPUT);
  assert.equal(w.ledger().storage.holds('hello-exchange-output-7731'), true);
  assert.equal((await ack(w, a.offerId)).body.state, 'SETTLED');
  assert.equal((await getOffer(w, a.offerId)).body.result, undefined);
  for (const store of [w.ledger().storage, a.p.storage, w.directory().storage]) assert.equal(store.holds('hello-exchange-output-7731'), false);
  assert.equal(w.ledger().storage.holds('Summarize the README'), false, 'task body is not stored either');
  assert.match((await w.ledger().storage.get('offer:' + a.offerId)).resultHash, /^sha256:/);
});

test('raw payment tokens are deleted after SETTLED', async () => {
  const w = makeWorld();
  const a = await deliveredOffer(w);
  const { passToken, jobToken } = await w.ledger().storage.get('tokens:' + a.offerId);
  const offer = await w.ledger().storage.get('offer:' + a.offerId);
  assert.match(offer.passTokenHash, /^sha256:[0-9a-f]{64}$/);
  assert.match(offer.jobTokenHash, /^sha256:[0-9a-f]{64}$/);
  await getOffer(w, a.offerId);
  // The pass token is gone at SETTLED even while the provider object has not yet taken the permit.
  const ledger = w.ledger();
  ledger.inst.permit = async () => false;
  assert.equal((await ack(w, a.offerId)).body.state, 'SETTLED');
  assert.deepEqual(await ledger.storage.get('tokens:' + a.offerId), { jobToken });
  assert.equal(ledger.storage.holds(passToken), false);
  delete ledger.inst.permit; // back to the real hand-over; the next ack retries it
  await ack(w, a.offerId);
  assert.equal(w.skyfire.calls.charge.length, 1);
  assert.equal(await w.ledger().storage.get('tokens:' + a.offerId), undefined);
  assert.equal(w.ledger().storage.holds(passToken), false);
  assert.equal(w.ledger().storage.holds(jobToken), false);
  // The provider object holds the job token only until the bridge confirms receipt of the permit.
  assert.equal(a.p.storage.holds(jobToken), true);
  await say(a.p, a.ws, { type: 'charge_permitted', offerId: a.offerId });
  assert.equal(a.p.storage.holds(jobToken), false);
});

test('a permit for an offline provider waits for its reconnect', async () => {
  const w = makeWorld();
  const a = await deliveredOffer(w);
  await getOffer(w, a.offerId);
  await a.p.inst.webSocketClose(a.ws, 1006, 'lost', false);
  assert.equal((await ack(w, a.offerId)).body.state, 'SETTLED');
  const again = await connectProvider(w);
  assert.equal(again.ws.of('charge_permitted').length, 1);
  assert.equal(again.ws.of('charge_permitted')[0].offerId, a.offerId);
});

test('a repeated charge permit is sent to the bridge only once', async () => {
  const w = makeWorld();
  const a = await deliveredOffer(w);
  await getOffer(w, a.offerId);
  await ack(w, a.offerId);
  // The ledger retries a permit whose response was lost; before and after the bridge's echo it is not resent.
  const again = () => a.p.inst.fetch(new Request('https://internal/charge-permitted', { method: 'POST', body: JSON.stringify({
    offerId: a.offerId, agentId: AGENT, jobToken: 'stub.repeat', priceUsd: 2, receipt: {} }) }));
  assert.equal((await again()).status, 200);
  await say(a.p, a.ws, { type: 'charge_permitted', offerId: a.offerId });
  assert.equal((await again()).status, 200);
  assert.equal(a.ws.of('charge_permitted').length, 1);
  assert.equal(a.p.storage.holds('stub.repeat'), false);
});

test('a payment token cannot pay for a second offer', async () => {
  const w = makeWorld();
  const { hash, ws } = await connectProvider(w);
  const first = offerBody(w, hash);
  assert.equal((await postOffer(w, first)).status, 201);
  const exp = Math.floor(first.deadline / 1000) + 3600;
  const samePass = await postOffer(w, { ...first, requestId: 'req-0002', jobToken: tok({ ssi: 'seller-dev-1', amount: 2, exp }) });
  assert.equal(samePass.body.error, 'PAY_TOKEN_REUSED');
  const sameJob = await postOffer(w, { ...first, requestId: 'req-0003', passToken: tok({ ssi: 'jaco-service-test', amount: 0.2, exp }) });
  assert.equal(sameJob.body.error, 'PAY_TOKEN_REUSED');
  assert.equal(ws.of('offer').length, 1);
  assert.equal((await postOffer(w, first)).body.created, false, 'a retry of the same request is still idempotent');
  // The index is kept until the token expires, then swept by the alarm.
  assert.equal((await w.ledger().storage.list({ prefix: 'tokenuse:' })).size, 2);
  w.clock = exp * 1000 + 1;
  await w.ledger().inst.alarm();
  assert.equal((await w.ledger().storage.list({ prefix: 'tokenuse:' })).size, 0);
});

test('no fee is charged once the provider can no longer charge its job token', async () => {
  const w = makeWorld();
  const deadline = w.clock + 5 * 60_000;
  const jobExp = Math.floor(deadline / 1000) + 300; // job token expires 5 min after the deadline
  const a = await acceptedOffer(w, { deadline, jobToken: tok({ ssi: 'seller-dev-1', amount: 2, exp: jobExp }) });
  w.clock = deadline + 1;
  await w.ledger().inst.alarm();
  assert.equal((await getOffer(w, a.offerId)).body.state, 'OUTCOME_UNKNOWN');
  const again = await connectProvider(w);
  await say(again.p, again.ws, { type: 'job_result', offerId: a.offerId, ok: true, output: OUTPUT, receipt: receipt() });
  assert.equal((await getOffer(w, a.offerId)).body.state, 'DELIVERED');
  w.clock = jobExp * 1000 - 60_000; // inside the provider's charge margin
  const late = await ack(w, a.offerId);
  assert.equal(late.body.error, 'JOB_TOKEN_EXPIRED');
  assert.equal(w.skyfire.calls.charge.length, 0);
  assert.equal(await w.ledger().storage.get('fee:' + a.offerId), undefined);
});

test('an in-flight or unknown fee charge is reported, never hidden by job token expiry', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const skyfire = stubSkyfire({ chargeImpl: async () => { await gate; throw new Error('network timeout'); } });
  const w = makeWorld({ skyfire });
  const deadline = w.clock + 60_000;
  const jobExp = Math.floor(deadline / 1000) + 30; // margin starts 30 s after the reservation
  const a = await deliveredOffer(w, { deadline, jobToken: tok({ ssi: 'seller-dev-1', amount: 2, exp: jobExp }) });
  const first = ack(w, a.offerId); // charge in flight
  await new Promise((r) => setTimeout(r, 5));
  w.clock += 70_000; // inside the job token margin, reservation 70 s old (still fresh)
  assert.ok(w.clock >= jobExp * 1000 - 60_000);
  const during = await ack(w, a.offerId);
  assert.equal(during.body.error, 'FEE_CHARGE_IN_PROGRESS');
  release();
  assert.equal((await first).body.error, 'FEE_OUTCOME_UNKNOWN');
  const after = await ack(w, a.offerId);
  assert.equal(after.body.error, 'FEE_OUTCOME_UNKNOWN');
  assert.equal(after.body.state, 'DELIVERED');
  // A pending reservation that went stale past the margin is unknown, not JOB_TOKEN_EXPIRED.
  await w.ledger().storage.put('fee:' + a.offerId, { pending: true, reservedAt: w.clock - 3 * 60_000 });
  assert.equal((await ack(w, a.offerId)).body.error, 'FEE_OUTCOME_UNKNOWN');
  assert.equal(skyfire.calls.charge.length, 1);
});

test('a result arriving after the job token charge window is refused', async () => {
  const w = makeWorld();
  const deadline = w.clock + 5 * 60_000;
  const jobExp = Math.floor(deadline / 1000) + 300;
  const a = await acceptedOffer(w, { deadline, jobToken: tok({ ssi: 'seller-dev-1', amount: 2, exp: jobExp }) });
  w.clock = jobExp * 1000 - 30_000;
  await w.ledger().inst.alarm();
  const again = await connectProvider(w);
  await say(again.p, again.ws, { type: 'job_result', offerId: a.offerId, ok: true, output: OUTPUT, receipt: receipt() });
  assert.equal(again.ws.of('result_rejected').at(-1)?.error, 'RESULT_TOO_LATE');
  assert.equal((await getOffer(w, a.offerId)).body.state, 'OUTCOME_UNKNOWN');
  assert.equal((await ack(w, a.offerId)).body.error, 'OFFER_NOT_DELIVERED');
  assert.equal(w.skyfire.calls.charge.length, 0);
});

test('listed card carries a verifiable JACO signature', async () => {
  const w = makeWorld();
  const { hash, card } = await connectProvider(w);
  const { cards } = await (await w.directory().inst.fetch(new Request('https://internal/cards'))).json();
  assert.equal(cards.length, 1);
  const [listed] = cards;
  assert.equal(listed.cardHash, hash);
  assert.deepEqual(listed.card, card);
  assert.equal(listed.priceUsd, 2);
  assert.equal(listed.feeUsd, passFeeUsd(2));
  assert.equal(listed.online, true);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(w.env.EXCHANGE_SIGNING_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const sig = Buffer.from(listed.jacoSignature, 'base64url');
  assert.equal(await crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(hash)), true);
  assert.equal(await crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode('sha256:' + '0'.repeat(64))), false);
});

test('a card without a Skyfire seller id cannot be published', async () => {
  const w = makeWorld();
  const card = makeCard();
  delete card.jaco.provider.sellerServiceId;
  const { ws } = await connectProvider(w, { card });
  assert.equal(ws.of('error').at(-1)?.error, 'CARD_SELLER_MISSING');
  assert.deepEqual((await (await w.directory().inst.fetch(new Request('https://internal/cards'))).json()).cards, []);
  const res = await w.directory().inst.fetch(new Request('https://internal/publish', { method: 'POST', body: JSON.stringify({ agentId: AGENT, ownerSub: 'dev-1', card }) }));
  assert.equal((await res.json()).error, 'CARD_SELLER_MISSING');
});

test('decision window, deadline and unknown-outcome token retention run on the ledger alarm', async () => {
  const w = makeWorld();
  const { p, ws, hash } = await connectProvider(w);
  const ledger = w.ledger();
  const timeout = await postOffer(w, offerBody(w, hash, { requestId: 'req-timeout' }));
  assert.ok(ledger.storage.alarmAt <= w.clock + 60_000);
  w.clock += 60_001;
  await ledger.inst.alarm();
  const t = (await getOffer(w, timeout.body.offerId)).body;
  assert.deepEqual([t.state, t.reason], ['DECLINED', 'DECISION_TIMEOUT']);
  assert.equal(await ledger.storage.get('tokens:' + timeout.body.offerId), undefined);
  // A late decision for a timed-out offer is refused and the bridge is told the offer is closed.
  await say(p, ws, { type: 'offer_decision', offerId: timeout.body.offerId, accept: true });
  assert.equal(ws.of('offer_closed').at(-1)?.offerId, timeout.body.offerId);

  const short = await postOffer(w, offerBody(w, hash, { requestId: 'req-short', deadline: w.clock + 30_000 }));
  w.clock += 30_001;
  await ledger.inst.alarm();
  assert.equal((await getOffer(w, short.body.offerId)).body.state, 'EXPIRED');

  const running = await postOffer(w, offerBody(w, hash, { requestId: 'req-running', deadline: w.clock + 5 * 60_000 }));
  await say(p, ws, { type: 'offer_decision', offerId: running.body.offerId, accept: true });
  w.clock += 5 * 60_000 + 1;
  await ledger.inst.alarm();
  assert.equal((await getOffer(w, running.body.offerId)).body.state, 'OUTCOME_UNKNOWN');
  assert.ok(await ledger.storage.get('tokens:' + running.body.offerId));
  w.clock += 24 * 3600_000;
  await ledger.inst.alarm();
  assert.equal(await ledger.storage.get('tokens:' + running.body.offerId), undefined);
  assert.equal(w.skyfire.calls.charge.length, 0);
});

test('a failed job result is relayed but never charged', async () => {
  const w = makeWorld();
  const a = await acceptedOffer(w);
  await say(a.p, a.ws, { type: 'job_result', offerId: a.offerId, ok: false, output: 'OUTCOME_UNKNOWN', receipt: receipt() });
  const seen = await getOffer(w, a.offerId);
  assert.equal(seen.body.state, 'FAILED');
  assert.equal(seen.body.result.ok, false);
  assert.equal((await ack(w, a.offerId)).body.error, 'OFFER_NOT_DELIVERED');
  assert.equal(w.skyfire.calls.charge.length, 0);
  assert.equal(await w.ledger().storage.get('tokens:' + a.offerId), undefined);
});

test('another agent cannot decide or deliver an offer routed to a different agent', async () => {
  const w = makeWorld();
  const a = await acceptedOffer(w);
  const other = await connectProvider(w, { agentId: 'agent-test-0002', card: makeCard({ name: 'Other agent' }) });
  await say(other.p, other.ws, { type: 'job_result', offerId: a.offerId, ok: true, output: OUTPUT, receipt: receipt() });
  assert.equal((await getOffer(w, a.offerId)).body.state, 'ACCEPTED');
  // Even a forged internal event naming the wrong agent is refused by the ledger.
  const forged = await w.ledger().inst.fetch(new Request('https://internal/provider-event', { method: 'POST', body: JSON.stringify({
    kind: 'result', offerId: a.offerId, agentId: 'agent-test-0002', result: { ok: true, output: OUTPUT, receipt: receipt() } }) }));
  assert.equal(forged.status, 403);
  assert.equal((await getOffer(w, a.offerId)).body.state, 'ACCEPTED');
});

test('pure ledger: deliveredAck reserves once even without the Durable Object wrapper', async () => {
  const storage = new Store();
  const skyfire = stubSkyfire({ chargeImpl: async (t, amountUsd) => { await new Promise((r) => setTimeout(r, 5)); return { ok: true }; } });
  const config = { invites: new Set(['cust-1']), serviceId: 'jaco-service-test', fee: { percent: 10, minUsd: 0.05, maxUsd: 10 } };
  const card = makeCard();
  const hash = await cardHash(card);
  const w = { clock: START };
  const { offer, created } = await createOffer(storage, offerBody(w, hash), {
    config, skyfire, now: START, lookupCard: async () => ({ card, agentId: AGENT }),
  });
  assert.equal(created, true);
  assert.equal(offer.feeUsd, 0.2);
  await storage.put('offer:' + offer.offerId, { ...offer, state: 'DELIVERED' });
  const permits = [];
  const permit = async (o, jobToken) => { permits.push(jobToken); return true; };
  const out = await Promise.all([1, 2, 3, 4].map(() => deliveredAck(storage, offer.offerId, { skyfire, config, now: START, permit })));
  assert.equal(skyfire.calls.charge.length, 1);
  assert.equal(permits.length, 1);
  assert.equal(out.filter((r) => r.state === 'SETTLED').length >= 1, true);
});

test('real Skyfire verifier is wired with the card seller and JACO service id', async () => {
  const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'test-kid', alg: 'ES256', use: 'sig' };
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const sign = async (claims) => {
    const h = b64({ alg: 'ES256', typ: 'kya-pay+jwt', kid: 'test-kid' });
    const p = b64({ iss: 'https://app.skyfire.xyz', env: 'production', iat: START / 1000 - 10, exp: START / 1000 + 7200, jti: `tok-${crypto.randomUUID()}`, cur: 'USD', ...claims });
    const s = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(`${h}.${p}`));
    return `${h}.${p}.${Buffer.from(s).toString('base64url')}`;
  };
  resetJwksCache();
  const w = makeWorld({ skyfire: null });
  // An unrelated repo-scan seller id must not leak into exchange token checks.
  w.env.SKYFIRE_SELLER_SERVICE_ID = 'repo-scan-service';
  const charges = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/jwks.json')) return new Response(JSON.stringify({ keys: [jwk] }));
    if (String(url).endsWith('/api/v1/tokens/charge')) { charges.push({ key: init.headers['skyfire-api-key'], body: JSON.parse(init.body) }); return new Response(JSON.stringify({ amountCharged: '0.2' })); }
    throw new Error('unexpected ' + url);
  };
  const { hash, p, ws } = await connectProvider(w);
  const ledger = w.ledger();
  for (const inst of [ledger.inst, p.inst]) { inst.skyfire = undefined; inst.fetchImpl = fetchImpl; }
  const body = offerBody(w, hash, {
    passToken: await sign({ ssi: 'jaco-service-test', amount: '0.2' }),
    jobToken: await sign({ ssi: 'seller-dev-1', amount: '2' }),
  });
  const wrong = await postOffer(w, { ...body, requestId: 'req-wrong', passToken: await sign({ ssi: 'seller-dev-1', amount: '0.2' }) });
  assert.equal(wrong.body.error, 'PASS_TOKEN_INVALID');
  const made = await postOffer(w, body);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  await say(p, ws, { type: 'offer_decision', offerId: made.body.offerId, accept: true });
  await say(p, ws, { type: 'job_result', offerId: made.body.offerId, ok: true, output: OUTPUT, receipt: receipt() });
  assert.equal((await ack(w, made.body.offerId)).body.state, 'SETTLED');
  assert.equal(charges.length, 1);
  assert.equal(charges[0].key, 'placeholder-not-a-key');
  assert.equal(charges[0].body.token, body.passToken);
  assert.equal(charges[0].body.chargeAmount, '0.2');
  resetJwksCache();
});

test('worker exports the three exchange Durable Object classes', () => {
  assert.equal(worker.JacoExchangeLedger, JacoExchangeLedger);
  assert.equal(worker.JacoExchangeProvider, JacoExchangeProvider);
  assert.equal(worker.JacoExchangeDirectory, JacoExchangeDirectory);
});
