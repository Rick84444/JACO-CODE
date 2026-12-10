import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { cardHash } from '../src/protocol.mjs';
import { createMcpAdapter } from '../src/agent-adapter.mjs';
import { createRunner } from '../src/runner.mjs';
import { defaultRules } from '../src/rules.mjs';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'echo-mcp-agent.mjs');
const SLOW_FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'slow-mcp-agent.mjs');
const AGENT_ID = 'agt_test_0001';
const TOKEN = 'placeholder-provider-token';
const SELLER_KEY = 'placeholder-seller-key';
const card = {
  name: 'Echo agent', description: 'Echoes text back.', version: '1.0.0',
  skills: [{ id: 'echo', name: 'echo', description: 'Returns the text it is given.', tags: [] }],
  defaultInputModes: ['text/plain'], defaultOutputModes: ['text/plain'],
  jaco: { pricing: { model: 'fixed', amountUsd: 2.5, currency: 'USD' }, accepts: ['skyfire'], approval: 'auto', latencySeconds: 60, provider: { displayName: 'Test developer', sellerServiceId: 'placeholder-seller-service' } },
};

// Fake JACO Cloud provider endpoint: one socket at a time, a queue of received messages.
async function fakeCloud() {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((r) => wss.once('listening', r));
  const cloud = { wss, socket: null, inbox: [], waiters: [], connections: 0, headers: null, url: null };
  wss.on('connection', (ws, req) => {
    cloud.connections++; cloud.socket = ws; cloud.headers = req.headers; cloud.url = req.url;
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      cloud.inbox.push(msg);
      for (const w of [...cloud.waiters]) if (w.match(msg)) { cloud.waiters.splice(cloud.waiters.indexOf(w), 1); w.resolve(msg); }
    });
  });
  cloud.origin = `http://127.0.0.1:${wss.address().port}`;
  cloud.send = (m) => cloud.socket.send(JSON.stringify(m));
  cloud.next = (type, pred = () => true, ms = 8000) => {
    const seen = cloud.inbox.find((m) => m.type === type && pred(m) && !m.__taken);
    if (seen) { seen.__taken = true; return Promise.resolve(seen); }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), ms);
      cloud.waiters.push({ match: (m) => m.type === type && pred(m), resolve: (m) => { clearTimeout(t); m.__taken = true; resolve(m); } });
    });
  };
  // Answers provider_hello like the cloud provider object.
  cloud.handshake = async () => {
    const hello = await cloud.next('provider_hello');
    assert.equal(hello.agentId, AGENT_ID);
    assert.equal(hello.cardHash, await cardHash(hello.card));
    cloud.send({ type: 'provider_ready', agentId: AGENT_ID, cardHash: hello.cardHash, priceUsd: 2.5, feeUsd: 0.25, jacoSignature: 'sig' });
    return hello;
  };
  cloud.close = () => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); });
  return cloud;
}

function countingAdapter(inner = createMcpAdapter(`"${process.execPath}" "${FIXTURE}"`, { tool: 'echo' })) {
  const a = { calls: [], describe: () => inner.describe(), close: () => inner.close() };
  a.run = async (task, opts) => { a.calls.push(task); return inner.run(task, opts); };
  return a;
}

function fakeSkyfire(status = 200) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(status === 200 ? { amountCharged: '2.5', remainingBalance: '0' } : { message: 'TOKEN_SPENT' }), { status });
  };
  return { calls, fetchImpl };
}

async function setup({ seedJobs, status = 200, rules = defaultRules(), inner } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'jaco-agent-run-'));
  if (seedJobs) writeFileSync(join(home, 'jobs.json'), JSON.stringify(seedJobs));
  const cloud = await fakeCloud();
  const adapter = countingAdapter(inner);
  const sky = fakeSkyfire(status);
  const logs = [];
  const runner = createRunner({
    origin: cloud.origin, providerToken: TOKEN, agentId: AGENT_ID, card, adapter, rules, home,
    loadSellerKey: async () => SELLER_KEY, fetchImpl: sky.fetchImpl, log: (m) => logs.push(m),
    reconnect: { minMs: 50, maxMs: 200 },
  });
  const jobs = () => JSON.parse(readFileSync(join(home, 'jobs.json'), 'utf8')).jobs;
  const done = async () => { await runner.stop(); await adapter.close(); await cloud.close(); rmSync(home, { recursive: true, force: true }); };
  return { home, cloud, adapter, sky, logs, runner, jobs, done };
}

const offer = (offerId, over = {}) => ({ type: 'offer', offerId, cardHash: null, task: 'hello', priceUsd: 2.5, deadline: Date.now() + 120_000, ...over });

async function runToResult(t, offerId) {
  const hash = await cardHash(card);
  t.cloud.send({ ...offer(offerId), cardHash: hash });
  const decision = await t.cloud.next('offer_decision', (m) => m.offerId === offerId);
  assert.equal(decision.accept, true);
  assert.equal(t.adapter.calls.length, 0, 'no work before offer_confirmed');
  t.cloud.send({ type: 'offer_confirmed', offerId, state: 'ACCEPTED' });
  return t.cloud.next('job_result', (m) => m.offerId === offerId);
}

test('accepted offer runs once and sends job_result with receipt', async () => {
  const t = await setup();
  try {
    t.runner.start();
    await t.cloud.handshake();
    assert.equal(t.cloud.headers.authorization, `Bearer ${TOKEN}`);
    assert.match(t.cloud.url, /^\/exchange\/ws\?role=provider$/);
    const result = await runToResult(t, 'ofr_run_1');
    assert.equal(result.ok, true);
    assert.equal(result.output, 'echo: hello');
    assert.equal(result.receipt.exitStatus, 0);
    assert.ok(result.receipt.startedAt <= result.receipt.finishedAt);
    assert.deepEqual(t.adapter.calls, ['hello']);
    assert.equal(t.jobs().ofr_run_1.state, 'DONE');
    t.cloud.send({ type: 'result_ack', offerId: 'ofr_run_1', state: 'DELIVERED', resultHash: 'sha256:' + '1'.repeat(64) });
    await waitFor(() => t.jobs().ofr_run_1.resultAcked === true);
    assert.equal(t.jobs().ofr_run_1.result, undefined, 'result body dropped after ack');
    assert.ok(!readFileSync(join(t.home, 'jobs.json'), 'utf8').includes('hello'), 'task body never stored');
    // A second confirmation for the same offer does not run the agent again.
    t.cloud.send({ type: 'offer_confirmed', offerId: 'ofr_run_1', state: 'ACCEPTED' });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(t.adapter.calls.length, 1);
  } finally { await t.done(); }
});

test('offer outside the rules is declined and never run', async () => {
  const t = await setup();
  try {
    t.runner.start();
    const hello = await t.cloud.handshake();
    t.cloud.send({ ...offer('ofr_cheap', { priceUsd: 1 }), cardHash: hello.cardHash });
    const d = await t.cloud.next('offer_decision', (m) => m.offerId === 'ofr_cheap');
    assert.deepEqual([d.accept, d.reason], [false, 'PRICE_MISMATCH']);
    t.cloud.send({ ...offer('ofr_closed'), cardHash: hello.cardHash });
    await t.cloud.next('offer_decision', (m) => m.offerId === 'ofr_closed');
    t.cloud.send({ type: 'offer_closed', offerId: 'ofr_closed', state: 'EXPIRED' });
    await waitFor(() => t.jobs().ofr_closed?.state === 'CLOSED');
    t.cloud.send({ type: 'offer_confirmed', offerId: 'ofr_closed', state: 'ACCEPTED' });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(t.adapter.calls.length, 0);
  } finally { await t.done(); }
});

test('charge_permitted triggers chargeToken with the job token', async () => {
  const t = await setup();
  try {
    t.runner.start();
    await t.cloud.handshake();
    await runToResult(t, 'ofr_pay_1');
    t.cloud.send({ type: 'result_ack', offerId: 'ofr_pay_1', state: 'DELIVERED', resultHash: 'sha256:' + '1'.repeat(64) });
    // A permit for an offer this bridge never delivered is not charged.
    t.cloud.send({ type: 'charge_permitted', offerId: 'ofr_stranger', jobToken: 'placeholder.stranger.token', priceUsd: 2.5, receipt: {} });
    await t.cloud.next('charge_permitted', (m) => m.offerId === 'ofr_stranger');
    t.cloud.send({ type: 'charge_permitted', offerId: 'ofr_pay_1', jobToken: 'placeholder.job.token', priceUsd: 2.5, receipt: { feeChargeId: 'sky_x' } });
    const echo = await t.cloud.next('charge_permitted', (m) => m.offerId === 'ofr_pay_1');
    assert.deepEqual(Object.keys(echo).filter((k) => k !== '__taken').sort(), ['offerId', 'type'], 'echo carries no token');
    assert.equal(t.sky.calls.length, 1);
    assert.equal(t.sky.calls[0].url, 'https://api.skyfire.xyz/api/v1/tokens/charge');
    assert.equal(t.sky.calls[0].headers['skyfire-api-key'], SELLER_KEY);
    assert.deepEqual(t.sky.calls[0].body, { token: 'placeholder.job.token', chargeAmount: '2.5' });
    assert.equal(t.jobs().ofr_pay_1.state, 'CHARGED');
    // A resent permit (lost echo, reconnect) is echoed but never charged again.
    t.cloud.send({ type: 'charge_permitted', offerId: 'ofr_pay_1', jobToken: 'placeholder.job.token', priceUsd: 2.5, receipt: {} });
    await t.cloud.next('charge_permitted', (m) => m.offerId === 'ofr_pay_1');
    assert.equal(t.sky.calls.length, 1);
    const raw = readFileSync(join(t.home, 'jobs.json'), 'utf8');
    assert.ok(!raw.includes('placeholder.job.token') && !raw.includes(SELLER_KEY), 'tokens and keys never stored');
    assert.ok(!t.logs.join('\n').includes('placeholder.job.token') && !t.logs.join('\n').includes(SELLER_KEY));
  } finally { await t.done(); }
});

test('a refused charge is recorded as CHARGE_FAILED and still echoed', async () => {
  const t = await setup({ status: 402 });
  try {
    t.runner.start();
    await t.cloud.handshake();
    await runToResult(t, 'ofr_pay_2');
    t.cloud.send({ type: 'charge_permitted', offerId: 'ofr_pay_2', jobToken: 'placeholder.job.token2', priceUsd: 2.5, receipt: {} });
    await t.cloud.next('charge_permitted', (m) => m.offerId === 'ofr_pay_2');
    const job = t.jobs().ofr_pay_2;
    assert.equal(job.state, 'CHARGE_FAILED');
    assert.match(job.chargeError, /TOKEN_SPENT/);
    assert.ok(t.logs.some((l) => /charge failed/i.test(l)));
    t.cloud.send({ type: 'charge_permitted', offerId: 'ofr_pay_2', jobToken: 'placeholder.job.token2', priceUsd: 2.5, receipt: {} });
    await t.cloud.next('charge_permitted', (m) => m.offerId === 'ofr_pay_2');
    assert.equal(t.sky.calls.length, 1, 'never retried');
  } finally { await t.done(); }
});

test('restart does not rerun an accepted offer', async () => {
  const now = Date.now();
  const t = await setup({ seedJobs: { version: 1, jobs: {
    ofr_old_1: { state: 'ACCEPTED', acceptedAt: now - 1000, priceUsd: 2.5 },
    ofr_old_2: { state: 'RUNNING', acceptedAt: now - 1000, startedAt: now - 900, priceUsd: 2.5 },
    ofr_paid: { state: 'CHARGING', acceptedAt: now - 1000, priceUsd: 2.5 },
  } } });
  try {
    t.runner.start();
    await t.cloud.handshake();
    for (const id of ['ofr_old_1', 'ofr_old_2']) {
      const r = await t.cloud.next('job_result', (m) => m.offerId === id);
      assert.equal(r.ok, false);
      assert.equal(r.output, 'OUTCOME_UNKNOWN');
      assert.equal(typeof r.receipt.exitStatus, 'number');
    }
    // The offer confirmed again after restart is still not run.
    t.cloud.send({ type: 'offer_confirmed', offerId: 'ofr_old_1', state: 'ACCEPTED' });
    // A permit for an offer whose charge was in flight at the crash is never charged blindly.
    t.cloud.send({ type: 'charge_permitted', offerId: 'ofr_paid', jobToken: 'placeholder.job.token3', priceUsd: 2.5, receipt: {} });
    await t.cloud.next('charge_permitted', (m) => m.offerId === 'ofr_paid');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(t.adapter.calls.length, 0, 'agent not called');
    assert.equal(t.sky.calls.length, 0);
    assert.equal(t.jobs().ofr_paid.state, 'CHARGE_FAILED');
    assert.equal(t.jobs().ofr_old_1.state, 'DONE');
  } finally { await t.done(); }
});

test('an unacknowledged result is resent after reconnect, not rerun', async () => {
  const t = await setup();
  try {
    t.runner.start();
    await t.cloud.handshake();
    await runToResult(t, 'ofr_re_1');
    t.cloud.socket.terminate();
    await t.cloud.handshake();
    const again = await t.cloud.next('job_result', (m) => m.offerId === 'ofr_re_1');
    assert.equal(again.output, 'echo: hello');
    assert.equal(t.adapter.calls.length, 1);
    assert.equal(t.cloud.connections, 2);
  } finally { await t.done(); }
});

test('a revoked or expired provider token stops the runner', async () => {
  const t = await setup();
  try {
    const stopped = t.runner.start();
    await t.cloud.handshake();
    t.cloud.socket.close(4003, 'Agent revoked');
    const reason = await stopped;
    assert.equal(reason, 'REVOKED_OR_EXPIRED');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(t.cloud.connections, 1, 'no reconnect after 4003');
  } finally { await t.done(); }
});

test('a job past its deadline is aborted, reported DEADLINE_PASSED and frees the slot', async () => {
  const t = await setup({ inner: createMcpAdapter(`"${process.execPath}" "${SLOW_FIXTURE}"`) });
  try {
    t.runner.start();
    const hello = await t.cloud.handshake();
    t.cloud.send({ ...offer('ofr_slow', { deadline: Date.now() + 1500 }), cardHash: hello.cardHash });
    await t.cloud.next('offer_decision', (m) => m.offerId === 'ofr_slow');
    t.cloud.send({ type: 'offer_confirmed', offerId: 'ofr_slow', state: 'ACCEPTED' });
    const r = await t.cloud.next('job_result', (m) => m.offerId === 'ofr_slow', 6000);
    assert.deepEqual([r.ok, r.output, r.receipt.exitStatus], [false, 'DEADLINE_PASSED', 1]);
    assert.equal(t.jobs().ofr_slow.state, 'DONE');
    assert.equal(t.jobs().ofr_slow.resultOk, false);
    // The single concurrency slot is free again.
    t.cloud.send({ ...offer('ofr_next'), cardHash: hello.cardHash });
    const d = await t.cloud.next('offer_decision', (m) => m.offerId === 'ofr_next');
    assert.equal(d.accept, true);
  } finally { await t.done(); }
});

test('no charge for a recovered job or a failed result, even when permitted', async () => {
  const failing = { describe: async () => ({ tools: [] }), run: async () => ({ ok: false, output: 'agent failed' }), close: async () => {} };
  const t = await setup({ inner: failing, seedJobs: { version: 1, jobs: { ofr_rec: { state: 'ACCEPTED', acceptedAt: Date.now() - 1000, priceUsd: 2.5 } } } });
  try {
    t.runner.start();
    await t.cloud.handshake();
    await t.cloud.next('job_result', (m) => m.offerId === 'ofr_rec');
    t.cloud.send({ type: 'result_ack', offerId: 'ofr_rec', state: 'FAILED', resultHash: 'sha256:' + '2'.repeat(64) });
    await waitFor(() => t.jobs().ofr_rec.resultAcked === true);
    t.cloud.send({ type: 'charge_permitted', offerId: 'ofr_rec', jobToken: 'placeholder.rec.token', priceUsd: 2.5, receipt: {} });
    await t.cloud.next('charge_permitted', (m) => m.offerId === 'ofr_rec');
    assert.equal(t.jobs().ofr_rec.state, 'CHARGE_REFUSED');
    const r = await runToResult(t, 'ofr_bad');
    assert.equal(r.ok, false);
    t.cloud.send({ type: 'result_ack', offerId: 'ofr_bad', state: 'FAILED', resultHash: 'sha256:' + '3'.repeat(64) });
    await waitFor(() => t.jobs().ofr_bad.resultAcked === true);
    assert.equal(t.jobs().ofr_bad.resultOk, false, 'outcome kept after the result body is dropped');
    t.cloud.send({ type: 'charge_permitted', offerId: 'ofr_bad', jobToken: 'placeholder.bad.token', priceUsd: 2.5, receipt: {} });
    await t.cloud.next('charge_permitted', (m) => m.offerId === 'ofr_bad');
    assert.equal(t.jobs().ofr_bad.state, 'CHARGE_REFUSED');
    // A resent permit is echoed again, still without a charge.
    t.cloud.send({ type: 'charge_permitted', offerId: 'ofr_bad', jobToken: 'placeholder.bad.token', priceUsd: 2.5, receipt: {} });
    await t.cloud.next('charge_permitted', (m) => m.offerId === 'ofr_bad');
    assert.equal(t.sky.calls.length, 0);
  } finally { await t.done(); }
});

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (fn()) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 20)); }
  throw new Error('waitFor timed out');
}
