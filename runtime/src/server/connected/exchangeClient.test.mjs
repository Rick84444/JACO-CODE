import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AutonomyMandateStore } from '../autonomy/autonomyMandate.ts';
import { cardHash as hashCard } from '../../../../packages/jaco-agent-bridge/src/protocol.mjs';
import { createExchangeClient, createPendingStore, createExchangeTrust, TOKEN_MARGIN_MS } from './exchangeClient.mjs';
import { createPayToken, SKYFIRE_BUYER_SECRET } from './skyfireBuyer.mjs';
import { createJacoLinkHost } from './jacoLinkHost.mjs';
import { ContinuumRuntime } from '../continuum/continuumRuntime.mjs';

const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);
const PASS_SELLER = 'svc-jaco-pass-test';
const PROVIDER_SELLER = 'svc-provider-test';

const card = (amountUsd = 2) => ({
  name: 'Echo agent', description: 'Repeats the task.', version: '1.0.0',
  skills: [{ id: 'echo', name: 'Echo', tags: ['test'] }],
  jaco: { pricing: { model: 'fixed', amountUsd }, accepts: ['skyfire'], latencySeconds: 30,
    provider: { displayName: 'Test developer', sellerServiceId: PROVIDER_SELLER } },
});

const fixture = async (fn) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-exchange-client-'));
  try { return await fn(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
};

// In-memory stand-in for the Task 4 customer API. Each scenario scripts the GET responses.
async function fakeExchange({ price = 2, fee = 0.2, online = true } = {}) {
  const c = card(price);
  const hash = await hashCard(c);
  const ex = {
    hash, card: c, calls: [], offers: new Map(), byRequest: new Map(), acks: 0, script: [], failGet: 0,
    failPost: false, postAfterCreateFails: false, ackScript: [],
  };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  ex.linkFetch = async (pathname, init = {}) => {
    const method = init.method || 'GET';
    ex.calls.push({ method, pathname, body: init.body ? JSON.parse(init.body) : undefined });
    if (pathname === '/exchange/v1/cards' && method === 'GET') {
      return json(200, { passSellerServiceId: PASS_SELLER, cards: [{ cardHash: hash, card: c, priceUsd: price, feeUsd: fee, online, jacoSignature: 'sig' }] });
    }
    if (pathname === '/exchange/v1/offers' && method === 'POST') {
      if (ex.failPost) throw new TypeError('fetch failed');
      const body = JSON.parse(init.body);
      const known = ex.byRequest.get(body.requestId);
      if (known) return json(200, { ...ex.offers.get(known), created: false });
      const offer = { offerId: 'ofr_' + (ex.offers.size + 1).toString().padStart(8, '0'), requestId: body.requestId, cardHash: body.cardHash,
        agentId: 'agent_test_01', priceUsd: price, feeUsd: fee, deadline: body.deadline, state: 'ROUTED' };
      ex.offers.set(offer.offerId, offer); ex.byRequest.set(body.requestId, offer.offerId);
      if (ex.postAfterCreateFails) throw new TypeError('socket hang up');
      return json(201, { ...offer, created: true });
    }
    const m = /^\/exchange\/v1\/offers\/([A-Za-z0-9_-]+)(\/delivered)?$/.exec(pathname);
    if (m && method === 'GET') {
      if (ex.failGet > 0) { ex.failGet--; throw new TypeError('fetch failed'); }
      const offer = ex.offers.get(m[1]);
      if (!offer) return json(404, { error: 'OFFER_NOT_FOUND' });
      const step = ex.script.length ? ex.script.shift() : null;
      if (step) Object.assign(offer, step);
      const out = { ...offer };
      if (offer.state === 'DELIVERED') out.result = { ok: true, output: 'echo: hello', receipt: { tool: 'echo' } };
      if (offer.state === 'FAILED') out.result = { ok: false, output: 'boom', receipt: { tool: 'echo' } };
      return json(200, out);
    }
    if (m && m[2] && method === 'POST') {
      const offer = ex.offers.get(m[1]);
      const scripted = ex.ackScript.length ? ex.ackScript.shift() : null;
      if (scripted) return json(scripted.status, scripted.body);
      if (offer.state === 'SETTLED') return json(200, { state: 'SETTLED', feeChargeId: 'chg_1' });
      if (offer.state !== 'DELIVERED') return json(409, { error: 'OFFER_NOT_DELIVERED' });
      ex.acks++;
      offer.state = 'SETTLED';
      offer.fee = { chargeId: 'chg_1', amountUsd: fee };
      if (ex.ackResponseLost) throw new TypeError('socket hang up');
      return json(200, { state: 'SETTLED', feeChargeId: 'chg_1' });
    }
    return json(404, { error: 'EXCHANGE_ROUTE_NOT_FOUND' });
  };
  return ex;
}

const fakeSkyfire = () => {
  const s = { calls: [] };
  s.createPayToken = async (args) => { s.calls.push(args); return `h.${args.sellerServiceId}.${s.calls.length}`; };
  return s;
};

const clock = () => {
  let t = T0;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
};

const build = (root, ex, { skyfire = fakeSkyfire(), trust = null, mandates, time = clock() } = {}) => {
  const store = mandates || new AutonomyMandateStore(root);
  const client = createExchangeClient({
    linkFetch: ex.linkFetch, mandates: store, trust, skyfire,
    pending: createPendingStore(path.join(root, '.jaco', 'state', 'exchange', 'pending.json')),
    now: time.now, sleep: time.sleep,
  });
  return { client, store, skyfire, time };
};

const spendEntries = (root) => {
  const file = path.join(root, '.jaco', 'state', 'autonomy', 'exchange-budget.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).exchangeSpend : [];
};
const posts = (ex, suffix = '/exchange/v1/offers') => ex.calls.filter(c => c.method === 'POST' && c.pathname === suffix);

test('over budget never creates tokens or offers', () => fixture(async (root) => {
  const ex = await fakeExchange({ price: 5, fee: 0.5 });
  const { client, store, skyfire } = build(root, ex);
  // No budget confirmed yet.
  let r = await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_budget_unset' });
  assert.equal(r.state, 'REFUSED');
  assert.equal(r.reason, 'EXCHANGE_BUDGET_NOT_SET');
  // Budget confirmed, but price + fee (5.50) is above the 5.00 per-job cap.
  store.setExchangeBudget({}, 'operator');
  r = await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_budget_over' });
  assert.equal(r.state, 'REFUSED');
  assert.equal(r.reason, 'EXCHANGE_BUDGET_EXCEEDED');
  assert.equal(r.priceUsd, 5);
  assert.equal(r.feeUsd, 0.5);
  assert.equal(skyfire.calls.length, 0, 'no payment token may be created');
  assert.equal(posts(ex).length, 0, 'no offer may be sent');
  assert.deepEqual(client.pendingJobs(), []);
}));

test('delivered job acks once and records spend once', () => fixture(async (root) => {
  const ex = await fakeExchange({ price: 2, fee: 0.2 });
  const outcomes = [];
  const trust = { recordOutcome: async (o) => { outcomes.push(o); } };
  const { client, store } = build(root, ex, { trust });
  store.setExchangeBudget({}, 'operator');
  ex.script.push({ state: 'ACCEPTED' }, { state: 'DELIVERED' });
  const r = await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_delivered_1' });
  assert.equal(r.state, 'SETTLED');
  assert.equal(r.output, 'echo: hello');
  assert.deepEqual(r.receipt, { tool: 'echo' });
  assert.equal(r.feeChargeId, 'chg_1');
  assert.equal(r.spendRecorded, true);
  assert.equal(ex.acks, 1);
  assert.equal(posts(ex, `/exchange/v1/offers/${r.offerId}/delivered`).length, 1);
  let spend = spendEntries(root);
  assert.equal(spend.length, 1);
  assert.equal(spend[0].offerId, r.offerId);
  assert.equal(spend[0].amountCents, 220, 'price + fee is recorded');
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].success, true);
  assert.equal(outcomes[0].agentId, 'agent_test_01');
  // The same requestId again: the server answers the settled offer; nothing is acked or recorded twice.
  const again = await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_delivered_1' });
  assert.equal(again.state, 'SETTLED');
  assert.equal(ex.acks, 1);
  spend = spendEntries(root);
  assert.equal(spend.length, 1);
  assert.deepEqual(client.pendingJobs(), []);
}));

test('OUTCOME_UNKNOWN does not resubmit and resumes by requestId', () => fixture(async (root) => {
  const ex = await fakeExchange({ price: 2, fee: 0.2 });
  const first = build(root, ex);
  first.store.setExchangeBudget({}, 'operator');
  ex.script.push({ state: 'ACCEPTED' });
  ex.failGet = 1000; // connection lost after the offer was created
  const lost = await first.client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_unknown_1' });
  assert.equal(lost.state, 'OUTCOME_UNKNOWN');
  assert.equal(lost.requestId, 'req_unknown_1');
  assert.ok(lost.offerId);
  assert.equal(posts(ex).length, 1, 'the offer is never resubmitted automatically');
  assert.equal(spendEntries(root).length, 0, 'nothing is recorded as spent');
  const pendingFile = path.join(root, '.jaco', 'state', 'exchange', 'pending.json');
  const persisted = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
  assert.equal(persisted.jobs[0].requestId, 'req_unknown_1');
  assert.equal(persisted.jobs[0].offerId, lost.offerId);
  assert.doesNotMatch(fs.readFileSync(pendingFile, 'utf8'), /h\.svc-|passToken|jobToken|hello/, 'no payment tokens or task text at rest');
  // While unresolved, the job's price + fee stays reserved against the day cap.
  first.store.setExchangeBudget({ perJobUsd: 3, perDayUsd: 4, perMonthUsd: 100 }, 'operator');
  const blocked = await first.client.hire({ cardHash: ex.hash, task: 'other', requestId: 'req_unknown_2' });
  assert.equal(blocked.state, 'REFUSED');
  assert.equal(blocked.reason, 'EXCHANGE_BUDGET_EXCEEDED');

  // Restart: a new client reads the pending requestId from disk and resumes by polling, not by posting.
  ex.failGet = 0;
  ex.script.push({ state: 'DELIVERED' });
  const second = build(root, ex, { time: first.time });
  const resumed = await second.client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_unknown_1' });
  assert.equal(resumed.state, 'SETTLED');
  assert.equal(resumed.offerId, lost.offerId);
  assert.equal(posts(ex).length, 1, 'resume polls the known offerId');
  assert.equal(ex.acks, 1);
  assert.equal(spendEntries(root).length, 1);
  assert.deepEqual(second.client.pendingJobs(), []);
}));

test('a lost offer response resumes with the same requestId and the server answers the existing offer', () => fixture(async (root) => {
  const ex = await fakeExchange();
  const { client, store, skyfire } = build(root, ex);
  store.setExchangeBudget({}, 'operator');
  ex.postAfterCreateFails = true;
  const lost = await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_lost_post' });
  assert.equal(lost.state, 'OUTCOME_UNKNOWN');
  assert.equal(lost.offerId, null);
  assert.equal(ex.offers.size, 1);
  ex.postAfterCreateFails = false;
  ex.script.push({ state: 'DELIVERED' });
  const resumed = await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_lost_post' });
  assert.equal(resumed.state, 'SETTLED');
  assert.equal(ex.offers.size, 1, 'the idempotent requestId did not create a second offer');
  assert.deepEqual(posts(ex).map(p => p.body.requestId), ['req_lost_post', 'req_lost_post']);
  assert.equal(skyfire.calls.length, 4);
  // A different task under the same requestId is a conflict, never a silent reuse.
  ex.postAfterCreateFails = true;
  await client.hire({ cardHash: ex.hash, task: 'first', requestId: 'req_conflict_1' });
  const conflict = await client.hire({ cardHash: ex.hash, task: 'second', requestId: 'req_conflict_1' });
  assert.equal(conflict.state, 'REFUSED');
  assert.equal(conflict.reason, 'REQUEST_ID_CONFLICT');
}));

test('token expiry exceeds deadline', () => fixture(async (root) => {
  const ex = await fakeExchange({ price: 2, fee: 0.2 });
  const { client, store, skyfire } = build(root, ex);
  store.setExchangeBudget({}, 'operator');
  ex.script.push({ state: 'DELIVERED' });
  await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_expiry_1', deadlineSeconds: 600 });
  const offer = posts(ex)[0].body;
  assert.equal(offer.deadline, T0 + 600_000);
  assert.equal(skyfire.calls.length, 2);
  const [pass, job] = skyfire.calls;
  assert.equal(pass.sellerServiceId, PASS_SELLER);
  assert.equal(pass.amountUsd, 0.2);
  assert.equal(job.sellerServiceId, PROVIDER_SELLER);
  assert.equal(job.amountUsd, 2);
  for (const t of skyfire.calls) {
    assert.ok(Number.isInteger(t.expiresAt), 'Skyfire expiresAt is epoch seconds');
    assert.ok(t.expiresAt * 1000 >= offer.deadline + TOKEN_MARGIN_MS, 'token outlives the deadline by the margin');
  }
  assert.equal(TOKEN_MARGIN_MS, 600_000);
  assert.equal(offer.passToken, `h.${PASS_SELLER}.1`);
  assert.equal(offer.jobToken, `h.${PROVIDER_SELLER}.2`);
}));

test('a budget revoked before delivery withholds the ack, so nothing is charged', () => fixture(async (root) => {
  const ex = await fakeExchange();
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  ex.script.push({ state: 'ACCEPTED' });
  const realFetch = ex.linkFetch;
  let polled = 0;
  ex.linkFetch = async (p, init) => {
    if ((init?.method || 'GET') === 'GET' && p.startsWith('/exchange/v1/offers/') && ++polled === 2) {
      store.revokeExchangeBudget('operator');
      ex.script.push({ state: 'DELIVERED' });
    }
    return realFetch(p, init);
  };
  const { client } = build(root, ex, { mandates: store });
  const r = await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_revoked_1' });
  assert.equal(r.state, 'REFUSED');
  assert.equal(r.reason, 'EXCHANGE_BUDGET_NOT_SET');
  assert.equal(r.output, undefined);
  assert.equal(ex.acks, 0);
  assert.equal(spendEntries(root).length, 0);
}));

test('declined, offline and failed jobs are never charged; failure lowers trust', () => fixture(async (root) => {
  const ex = await fakeExchange();
  const outcomes = [];
  const { client, store } = build(root, ex, { trust: { recordOutcome: async (o) => { outcomes.push(o); } } });
  store.setExchangeBudget({}, 'operator');
  ex.script.push({ state: 'DECLINED', reason: 'PRICE_MISMATCH' });
  let r = await client.hire({ cardHash: ex.hash, task: 'a', requestId: 'req_declined_1' });
  assert.deepEqual([r.state, r.reason], ['DECLINED', 'PRICE_MISMATCH']);
  ex.script.push({ state: 'ACCEPTED' }, { state: 'FAILED', reason: 'JOB_FAILED' });
  r = await client.hire({ cardHash: ex.hash, task: 'b', requestId: 'req_failed_1' });
  assert.equal(r.state, 'FAILED');
  assert.equal(r.output, undefined);
  assert.equal(ex.acks, 0);
  assert.equal(spendEntries(root).length, 0);
  assert.deepEqual(outcomes.map(o => o.success), [false]);
  assert.deepEqual(client.pendingJobs(), []);
}));

test('an ambiguous fee charge stays pending, reserved and unrecorded', () => fixture(async (root) => {
  const ex = await fakeExchange();
  const { client, store } = build(root, ex);
  store.setExchangeBudget({}, 'operator');
  ex.script.push({ state: 'DELIVERED' });
  ex.ackScript.push({ status: 409, body: { error: 'FEE_OUTCOME_UNKNOWN' } });
  const r = await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_fee_unknown' });
  assert.deepEqual([r.state, r.reason], ['OUTCOME_UNKNOWN', 'FEE_OUTCOME_UNKNOWN']);
  assert.equal(spendEntries(root).length, 0);
  assert.equal(client.pendingJobs().length, 1);
  assert.equal(client.pendingJobs()[0].state, 'DELIVERED');
}));

test('an offline provider is refused before any token is created', () => fixture(async (root) => {
  const ex = await fakeExchange({ online: false });
  const { client, store, skyfire } = build(root, ex);
  store.setExchangeBudget({}, 'operator');
  const r = await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_offline_1' });
  assert.deepEqual([r.state, r.reason], ['REFUSED', 'PROVIDER_OFFLINE']);
  assert.equal(skyfire.calls.length, 0);
  assert.equal(posts(ex).length, 0);
}));

test('listAgents shows price, fee and total for listed cards', () => fixture(async (root) => {
  const ex = await fakeExchange({ price: 2, fee: 0.2 });
  const { client } = build(root, ex);
  const { agents } = await client.listAgents();
  assert.equal(agents.length, 1);
  assert.equal(agents[0].cardHash, ex.hash);
  assert.equal(agents[0].totalUsd, 2.2);
  assert.equal(agents[0].provider, 'Test developer');
}));

test('trust adapter records the outcome in the existing A2A trust registry', () => {
  const recorded = [], marked = [];
  const evidence = { recordInternal: (input) => { recorded.push(input); return { id: 'ev_' + recorded.length }; } };
  const a2aTrust = {
    observe: (base, c, ref) => ({ id: 'peer_x', base, name: c.name, ref }),
    markOutcome: (id, o) => { marked.push({ id, ...o }); return { id }; },
  };
  const trust = createExchangeTrust({ a2aTrust, evidence, origin: 'https://jacocode.com' });
  trust.recordOutcome({ agentId: 'agent_test_01', card: card(), cardHash: 'sha256:' + 'a'.repeat(64), offerId: 'ofr_1', success: true });
  assert.equal(recorded[0].kind, 'a2a-agent-card');
  assert.equal(marked.length, 1);
  assert.deepEqual(marked[0], { id: 'peer_x', success: true, evidenceRefs: ['ev_2'] });
});

test('skyfire buyer: unconfigured key fails closed without a request', async () => {
  let called = 0;
  await assert.rejects(createPayToken({ buyerApiKey: '', sellerServiceId: 's', amountUsd: 1, expiresAt: 2e9, fetchImpl: async () => { called++; } }), /SKYFIRE_BUYER_UNCONFIGURED/);
  assert.equal(called, 0);
  assert.equal(SKYFIRE_BUYER_SECRET, 'SKYFIRE_BUYER_KEY');
});

test('skyfire buyer: documented token request and response', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify({ token: 'aaa.bbb.ccc' }), { status: 200 }); };
  const key = 'buyer-key-' + Math.random().toString(36).slice(2);
  const token = await createPayToken({ buyerApiKey: key, sellerServiceId: 'svc-1', amountUsd: 0.2, expiresAt: 1_900_000_000, buyerTag: 'req_1:pass', fetchImpl, env: { SKYFIRE_ENV: 'sandbox' } });
  assert.equal(token, 'aaa.bbb.ccc');
  assert.equal(seen[0].url, 'https://api-sandbox.skyfire.xyz/api/v1/tokens');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers['skyfire-api-key'], key);
  assert.deepEqual(JSON.parse(seen[0].init.body), { type: 'pay', sellerServiceId: 'svc-1', tokenAmount: '0.20', expiresAt: 1_900_000_000, buyerTag: 'req_1:pass' });
  await createPayToken({ buyerApiKey: key, sellerServiceId: 'svc-1', amountUsd: 1, expiresAt: 1_900_000_000, fetchImpl, env: {} });
  assert.equal(seen[1].url, 'https://api.skyfire.xyz/api/v1/tokens');
  // Refusals carry Skyfire's code but never the key.
  const refusing = async () => new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'Seller service does not exist ' + key }), { status: 404 });
  await assert.rejects(createPayToken({ buyerApiKey: key, sellerServiceId: 'x', amountUsd: 1, expiresAt: 1_900_000_000, fetchImpl: refusing }),
    (e) => e.message === 'SKYFIRE_TOKEN_REFUSED_404_NOT_FOUND' && !e.message.includes(key));
  const garbage = async () => new Response(JSON.stringify({ token: 42 }), { status: 200 });
  await assert.rejects(createPayToken({ buyerApiKey: key, sellerServiceId: 'x', amountUsd: 1, expiresAt: 1_900_000_000, fetchImpl: garbage }), /SKYFIRE_TOKEN_RESPONSE_INVALID/);
});

test('link host authorizedFetch adds the bearer token for exchange paths only and never exposes it', () => fixture(async (root) => {
  const file = path.join(root, 'host.json');
  const hostToken = 'h'.repeat(120);
  fs.writeFileSync(file, JSON.stringify({ hostToken, deviceId: 'device-1', origin: 'https://jacocode.com' }));
  const seen = [];
  const host = createJacoLinkHost({ file, fetchImpl: async (url, init) => { seen.push({ url, init }); return new Response('{}', { status: 200 }); } });
  await host.authorizedFetch('/exchange/v1/cards');
  assert.equal(seen[0].url, 'https://jacocode.com/exchange/v1/cards');
  assert.equal(seen[0].init.headers.authorization, 'Bearer ' + hostToken);
  assert.equal(seen[0].init.redirect, 'error');
  assert.equal(seen[0].init.headers.origin, undefined);
  await host.authorizedFetch('/exchange/v1/offers', { method: 'POST', body: '{}', headers: { authorization: 'Bearer other' } });
  assert.equal(seen[1].init.headers.authorization, 'Bearer ' + hostToken, 'caller headers cannot replace the bearer');
  await assert.rejects(host.authorizedFetch('/link/v1/me'), /LINK_PATH_NOT_ALLOWED/);
  await assert.rejects(host.authorizedFetch('https://evil.example/exchange/v1/cards'), /LINK_PATH_NOT_ALLOWED/);
  assert.doesNotMatch(JSON.stringify(host.status()), /hhhhhhhh/);
  const unpaired = createJacoLinkHost({ file: path.join(root, 'none.json'), fetchImpl: async () => { throw new Error('no call expected'); } });
  await assert.rejects(unpaired.authorizedFetch('/exchange/v1/cards'), /LINK_NOT_PAIRED/);
}));

test('the Continuum emergency stop also revokes the exchange budget', () => fixture(async (root) => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  const order = [];
  const fakeRuntime = {
    autonomousCycles: { stopForOperator: () => order.push('cycles') },
    operator: { emergencyStop: () => { order.push('latch'); return { emergencyLatched: true }; } },
    scheduler: { stop: () => order.push('scheduler') },
    leases: { revokeAll: () => order.push('leases') },
  };
  ContinuumRuntime.prototype.onEmergencyStop.call(fakeRuntime, () => { order.push('hook'); store.revokeExchangeBudget('emergency-stop'); });
  ContinuumRuntime.prototype.onEmergencyStop.call(fakeRuntime, () => { throw new Error('a failing hook must not block the stop'); });
  const state = ContinuumRuntime.prototype.emergencyStop.call(fakeRuntime, 'operator', 'test');
  assert.equal(state.emergencyLatched, true);
  assert.equal(order.indexOf('latch') < order.indexOf('hook'), true, 'the stop latches before hooks run');
  assert.equal(store.getExchangeBudget(), null);
}));

test('emergency-stop.ps1 revokes the exchange budget on disk', () => {
  const ps = fs.readFileSync(new URL('../../../../agents/emergency-stop.ps1', import.meta.url), 'utf8');
  assert.ok(/exchange-budget\.json/.test(ps), 'emergency stop touches the exchange budget file');
  assert.ok(/"exchangeBudget":null/.test(ps), 'it sets exchangeBudget to null');
  assert.ok(/\.corrupt-/.test(ps), 'unreadable state is quarantined, not deleted');
  assert.ok(/quarantinedFrom/.test(ps), 'the quarantine marker matches revokeExchangeBudget');
});

test('a lost ack response keeps the delivered result; resume returns it and records spend once', () => fixture(async (root) => {
  const ex = await fakeExchange();
  const { client, store } = build(root, ex);
  store.setExchangeBudget({}, 'operator');
  ex.script.push({ state: 'DELIVERED' });
  ex.ackResponseLost = true;
  const lost = await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_ack_lost1' });
  assert.deepEqual([lost.state, lost.reason], ['OUTCOME_UNKNOWN', 'ACK_OUTCOME_UNKNOWN']);
  assert.equal(ex.acks, 1, 'the cloud settled the offer, but the response never arrived');
  assert.equal(spendEntries(root).length, 0);
  assert.equal(client.pendingJobs()[0].state, 'DELIVERED');
  ex.ackResponseLost = false;
  // The cloud no longer holds the result after settlement; the runtime kept it.
  const resumed = await client.hire({ cardHash: ex.hash, task: 'hello', requestId: 'req_ack_lost1' });
  assert.equal(resumed.state, 'SETTLED');
  assert.equal(resumed.output, 'echo: hello');
  assert.equal(resumed.feeChargeId, 'chg_1');
  assert.equal(ex.acks, 1);
  assert.equal(spendEntries(root).length, 1);
  assert.deepEqual(client.pendingJobs(), []);
}));

// Skyfire stand-in that takes real time, so concurrent hires interleave across the token calls.
const slowSkyfire = () => {
  const s = { calls: [] };
  s.createPayToken = async (args) => { s.calls.push(args); await new Promise(r => setTimeout(r, 15)); return `h.${args.sellerServiceId}.${s.calls.length}`; };
  return s;
};

test('concurrent hires cannot both pass a cap that fits only one', () => fixture(async (root) => {
  const ex = await fakeExchange({ price: 2, fee: 0.2 });
  const skyfire = slowSkyfire();
  const { client, store } = build(root, ex, { skyfire });
  store.setExchangeBudget({ perJobUsd: 3, perDayUsd: 4, perMonthUsd: 100 }, 'operator');
  ex.script.push({ state: 'DELIVERED' });
  const results = await Promise.all([
    client.hire({ cardHash: ex.hash, task: 'one', requestId: 'req_parallel_1' }),
    client.hire({ cardHash: ex.hash, task: 'two', requestId: 'req_parallel_2' }),
  ]);
  const states = results.map(r => r.state).sort();
  assert.deepEqual(states, ['REFUSED', 'SETTLED']);
  const refused = results.find(r => r.state === 'REFUSED');
  assert.equal(refused.reason, 'EXCHANGE_BUDGET_EXCEEDED');
  assert.equal(posts(ex).length, 1, 'exactly one offer is sent');
  assert.equal(skyfire.calls.length, 2, 'only the winner mints its pass and job token');
  assert.ok(skyfire.calls.every(c => !c.buyerTag.startsWith(refused.requestId)), 'the refused hire minted nothing');
  assert.equal(spendEntries(root).length, 1);
}));

test('a resumed job and a new hire cannot both pass a cap that fits only one', () => fixture(async (root) => {
  const ex = await fakeExchange({ price: 2, fee: 0.2 });
  const skyfire = slowSkyfire();
  const { client, store } = build(root, ex, { skyfire });
  store.setExchangeBudget({}, 'operator');
  ex.failPost = true;                               // the first offer never reached the cloud
  const lost = await client.hire({ cardHash: ex.hash, task: 'resume me', requestId: 'req_resume_par' });
  assert.deepEqual([lost.state, lost.offerId], ['OUTCOME_UNKNOWN', null]);
  ex.failPost = false;
  store.setExchangeBudget({ perJobUsd: 3, perDayUsd: 4, perMonthUsd: 100 }, 'operator');
  const mintedBefore = skyfire.calls.length;
  const postsBefore = posts(ex).length;
  ex.script.push({ state: 'DELIVERED' });
  const [fresh, resumed] = await Promise.all([
    client.hire({ cardHash: ex.hash, task: 'new job', requestId: 'req_new_par1' }),
    client.hire({ cardHash: ex.hash, task: 'resume me', requestId: 'req_resume_par' }),
  ]);
  const passed = [fresh, resumed].filter(r => r.state === 'SETTLED');
  assert.equal(passed.length, 1, 'exactly one of them proceeds');
  const blocked = fresh.state === 'SETTLED' ? resumed : fresh;
  assert.equal(blocked.reason, 'EXCHANGE_BUDGET_EXCEEDED');
  assert.equal(posts(ex).length - postsBefore, 1, 'exactly one offer is sent');
  assert.equal(skyfire.calls.length - mintedBefore, 2, 'only the one that proceeds mints tokens');
}));
