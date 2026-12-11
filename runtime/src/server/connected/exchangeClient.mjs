// Agent Exchange customer client: Aura hires provider agents through jacocode.com inside the
// operator's pre-set exchange budget (autonomyMandate.ts), with no per-job prompt.
// Runs only in the runtime server: the cloud refuses browser Origins, and the Link host token
// stays inside jacoLinkHost.authorizedFetch. Money rules (design §5.5, §8.2):
//   - price + fee is checked against the budget before any token or offer exists;
//   - unresolved jobs keep their amount reserved against the day and month caps;
//   - the delivery ack (the charge point) is sent only if the budget still allows it;
//   - a lost connection returns OUTCOME_UNKNOWN; the requestId is kept on disk and only an
//     explicit hire with the same requestId resumes it (re-poll, or an idempotent re-post).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cardHash as hashCard, validateCard, MAX_REQUEST_BYTES } from '../../../../packages/jaco-agent-bridge/src/protocol.mjs';

export const POLL_MS = 2000;
export const TOKEN_MARGIN_MS = 10 * 60_000;           // pay tokens outlive the offer deadline by 10 min
const DEFAULT_DEADLINE_S = 900;
const MIN_DEADLINE_S = 60;
const MAX_DEADLINE_S = 23 * 3600;                    // Skyfire clamps onboarded-seller tokens to 24 h
const MAX_POLL_FAILURES = 3;
const MAX_ACK_ATTEMPTS = 10;
const MAX_TASK_BYTES = MAX_REQUEST_BYTES - 1024;     // same bound as the cloud ledger
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,100}$/;
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const OFFER_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const NO_CHARGE = new Set(['DECLINED', 'EXPIRED', 'PROVIDER_OFFLINE']);
const cents = (usd) => Math.round(Number(usd) * 100);
const sha256 = (text) => 'sha256:' + crypto.createHash('sha256').update(String(text)).digest('hex');
const codeOf = (body, status) => (typeof body?.error === 'string' && CODE_RE.test(body.error) ? body.error : `EXCHANGE_HTTP_${status}`);

// Pending jobs: requestId, offerId and amounts only. No payment tokens and no task text at rest;
// a delivered result is kept until the spend is recorded, so a lost ack response never loses paid work.
export function createPendingStore(file) {
  const read = () => {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(data?.jobs) ? data.jobs : [];
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw new Error('EXCHANGE_PENDING_STATE_INVALID');
    }
  };
  const write = (jobs) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ schema: 'jaco.exchange-pending/v1', jobs }, null, 2), { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
  };
  return {
    list: () => read(),
    get: (requestId) => read().find((j) => j.requestId === requestId) || null,
    put: (job) => write([...read().filter((j) => j.requestId !== job.requestId), job]),
    remove: (requestId) => write(read().filter((j) => j.requestId !== requestId)),
  };
}

// Records exchange outcomes in the existing A2A trust registry (continuum/a2aTrustRegistry.mjs).
// The peer is the exchange agent; what is verified is that the exchange listed the card and
// reported the offer state, not who operates the agent.
export function createExchangeTrust({ a2aTrust, evidence, origin }) {
  return {
    recordOutcome({ agentId, card, cardHash, offerId, success }) {
      const base = `${origin}/exchange/v1/agents/${agentId}`;
      const listed = evidence.recordInternal({
        kind: 'a2a-agent-card', claim: `Exchange card "${card.name}" listed by the JACO Agent Exchange`,
        source: `${origin}/exchange/v1/cards`, verified: true,
        verificationMethod: 'Card listed by the exchange customer API (Link host token); card hash checked locally; provider identity not verified',
        data: { name: card.name, version: card.version, cardHash, agentId, identityVerified: false },
      }, 'agent-exchange');
      const peer = a2aTrust.observe(base, card, listed.id, 'agent-exchange');
      const outcome = evidence.recordInternal({
        kind: 'exchange-job-outcome', claim: `Exchange offer ${offerId} ${success ? 'settled' : 'failed'}`,
        source: `${origin}/exchange/v1/offers/${offerId}`, verified: true,
        verificationMethod: 'Offer state read from the exchange customer API',
        data: { offerId, cardHash, agentId, success },
      }, 'agent-exchange');
      return a2aTrust.markOutcome(peer.id, { success, evidenceRefs: [outcome.id] }, 'agent-exchange');
    },
  };
}

export function createExchangeClient({
  linkFetch, mandates, trust = null, skyfire, pending,
  now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = POLL_MS,
}) {
  const inFlight = new Set();

  async function call(method, pathname, body) {
    let res;
    try {
      res = await linkFetch(pathname, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    } catch (error) {
      // Only our own refusal codes pass through; transport errors are reported as lost.
      return { lost: true, error: /^LINK_[A-Z_]+$/.test(String(error?.message)) ? error.message : 'EXCHANGE_CONNECTION_LOST' };
    }
    const data = await res.json().catch(() => null);
    return { status: res.status, ok: res.ok, body: data };
  }

  async function readCards() {
    const r = await call('GET', '/exchange/v1/cards');
    if (r.lost) throw new Error(r.error);
    if (!r.ok) throw new Error(codeOf(r.body, r.status));
    const entries = Array.isArray(r.body?.cards) ? r.body.cards : [];
    const cards = [];
    for (const e of entries) {
      if (!e || typeof e.cardHash !== 'string' || !HASH_RE.test(e.cardHash) || !validateCard(e.card).ok) continue;
      // The hash pins the card content, its price included; a listing that does not match is dropped.
      if ((await hashCard(e.card)) !== e.cardHash) continue;
      const price = e.card.jaco.pricing.amountUsd;
      if (e.priceUsd !== price || !(Number(e.feeUsd) > 0)) continue;
      cards.push(e);
    }
    const passSeller = typeof r.body?.passSellerServiceId === 'string' && r.body.passSellerServiceId.length <= 128 ? r.body.passSellerServiceId : '';
    return { cards, passSeller };
  }

  async function listAgents() {
    const { cards } = await readCards();
    return {
      agents: cards.map((e) => ({
        cardHash: e.cardHash, name: e.card.name, description: e.card.description, version: e.card.version,
        provider: e.card.jaco.provider.displayName, latencySeconds: e.card.jaco.latencySeconds,
        skills: e.card.skills.map((s) => ({ id: s.id, name: s.name, tags: s.tags })),
        priceUsd: e.priceUsd, feeUsd: e.feeUsd, totalUsd: (cents(e.priceUsd) + cents(e.feeUsd)) / 100, online: e.online === true,
      })),
    };
  }

  // Amounts of unresolved jobs, held against the day and month caps until they resolve.
  // A job that was never seen delivered cannot be charged once its tokens have expired.
  function reservedUsd(exceptRequestId) {
    const t = now(), month = new Date(t).toISOString().slice(0, 7);
    let total = 0;
    for (const j of pending.list()) {
      if (j.requestId === exceptRequestId) continue;
      const delivered = j.state === 'DELIVERED' || j.state === 'SETTLED_UNRECORDED';
      if (delivered ? new Date(j.createdAt).toISOString().slice(0, 7) === month : t <= j.deadline + TOKEN_MARGIN_MS) total += cents(j.totalUsd);
    }
    return total / 100;
  }

  const summary = (job, extra) => ({
    requestId: job.requestId, offerId: job.offerId || null, cardHash: job.cardHash,
    priceUsd: job.priceUsd, feeUsd: job.feeUsd, ...extra,
  });
  const unknown = (job, reason) => {
    pending.put({ ...job, lastReason: reason, updatedAt: now() });
    return summary(job, { state: 'OUTCOME_UNKNOWN', reason });
  };
  const closed = (job, state, reason, extra = {}) => {
    pending.remove(job.requestId);
    return summary(job, { state, reason: reason || null, ...extra });
  };
  const recordTrust = async (job, success) => {
    if (!trust || !job.agentId || !job.card) return;
    try { await trust.recordOutcome({ agentId: job.agentId, card: job.card, cardHash: job.cardHash, offerId: job.offerId, success }); }
    catch { /* trust bookkeeping never changes the money outcome */ }
  };

  async function mintTokens(job, passSeller, sellerId) {
    const expiresAt = Math.ceil((job.deadline + TOKEN_MARGIN_MS) / 1000);
    const passToken = await skyfire.createPayToken({ sellerServiceId: passSeller, amountUsd: job.feeUsd, expiresAt, buyerTag: `${job.requestId}:pass` });
    const jobToken = await skyfire.createPayToken({ sellerServiceId: sellerId, amountUsd: job.priceUsd, expiresAt, buyerTag: `${job.requestId}:job` });
    return { passToken, jobToken };
  }

  // The caller has already persisted `job` (so its amount is reserved) in the same synchronous
  // step as its budget check; nothing awaits between the check and the reservation.
  async function submit(job, task, passSeller) {
    let tokens;
    try { tokens = await mintTokens(job, passSeller, job.card.jaco.provider.sellerServiceId); }
    catch (error) { return { refused: String(error?.message || 'SKYFIRE_UNAVAILABLE').slice(0, 80) }; }
    const r = await call('POST', '/exchange/v1/offers', {
      requestId: job.requestId, cardHash: job.cardHash, task, deadline: job.deadline,
      passToken: tokens.passToken, jobToken: tokens.jobToken,
    });
    if (r.lost) return { unknown: r.error };
    // The ledger validates before it stores anything, so a 4xx (or a 503 refusal) created no offer.
    if (!r.ok && (r.status < 500 || r.status === 503) && CODE_RE.test(String(r.body?.error))) return { refused: r.body.error };
    if (!r.ok || typeof r.body?.offerId !== 'string' || !OFFER_ID_RE.test(r.body.offerId)) return { unknown: codeOf(r.body, r.status) };
    const next = { ...job, offerId: r.body.offerId, agentId: typeof r.body.agentId === 'string' ? r.body.agentId : null, state: 'OPEN' };
    pending.put(next);
    return { job: next };
  }

  async function settle(job, feeChargeId) {
    let spend;
    try { spend = mandates.recordExchangeSpend(job.offerId, job.totalUsd, now()); }
    catch (error) { spend = { recorded: false, reason: String(error?.message || 'EXCHANGE_STATE_INVALID') }; }
    const spendRecorded = spend.recorded === true || spend.reason === 'ALREADY_RECORDED';
    // A settled charge that could not be recorded stays pending and reserved, never forgotten.
    if (spendRecorded) pending.remove(job.requestId);
    else pending.put({ ...job, state: 'SETTLED_UNRECORDED', lastReason: spend.reason, updatedAt: now() });
    // One trust outcome per offer: a later resume of an already recorded offer adds none.
    if (spend.reason !== 'ALREADY_RECORDED' && job.state !== 'SETTLED_UNRECORDED') await recordTrust(job, true);
    return summary(job, {
      state: 'SETTLED', output: job.result?.output, receipt: job.result?.receipt,
      feeChargeId: typeof feeChargeId === 'string' ? feeChargeId : null,
      spendRecorded, ...(spendRecorded ? {} : { spendReason: spend.reason }),
    });
  }

  async function acknowledge(job) {
    // The ack is the charge point: re-check the budget (it may have been revoked meanwhile).
    const check = mandates.evaluateExchangeSpend(job.totalUsd, now(), reservedUsd(job.requestId));
    if (!check.allowed) return closed(job, 'REFUSED', check.reason);
    for (let attempt = 0; attempt < MAX_ACK_ATTEMPTS; attempt++) {
      const r = await call('POST', `/exchange/v1/offers/${job.offerId}/delivered`);
      if (r.lost) return unknown(job, 'ACK_OUTCOME_UNKNOWN');
      if (r.ok && r.body?.state === 'SETTLED') return settle(job, r.body.feeChargeId);
      const code = codeOf(r.body, r.status);
      if (code === 'FEE_CHARGE_IN_PROGRESS') { await sleep(pollMs); continue; }
      if (code === 'JOB_TOKEN_EXPIRED' || code === 'FEE_CHARGE_FAILED') return closed(job, 'FAILED', code);
      return unknown(job, code);
    }
    return unknown(job, 'FEE_CHARGE_IN_PROGRESS');
  }

  async function follow(job) {
    let failures = 0;
    for (;;) {
      const r = await call('GET', `/exchange/v1/offers/${job.offerId}`);
      if (r.lost || (!r.ok && r.status >= 500)) {
        if (++failures >= MAX_POLL_FAILURES) return unknown(job, r.lost ? r.error : codeOf(r.body, r.status));
        await sleep(pollMs);
        continue;
      }
      failures = 0;
      if (r.status === 404) {
        // Gone after retention. A delivered job may have been charged; it stays pending for review.
        if (job.state === 'DELIVERED') return unknown(job, 'OFFER_NOT_FOUND');
        return closed(job, 'EXPIRED', 'OFFER_NOT_FOUND');
      }
      if (!r.ok) return unknown(job, codeOf(r.body, r.status));
      const offer = r.body || {};
      const reason = typeof offer.reason === 'string' && CODE_RE.test(offer.reason) ? offer.reason : null;
      if (offer.state === 'DELIVERED') {
        const result = offer.result;
        if (result && result.ok === true) job = { ...job, result: { output: result.output, receipt: result.receipt } };
        if (!job.result) return unknown(job, 'RESULT_MISSING');
        job = { ...job, state: 'DELIVERED' };
        pending.put(job);
        return acknowledge(job);
      }
      if (offer.state === 'SETTLED') return settle(job, offer.fee?.chargeId);
      if (NO_CHARGE.has(offer.state)) return closed(job, offer.state, reason);
      if (offer.state === 'FAILED') {
        await recordTrust(job, false);
        return closed(job, 'FAILED', reason || 'JOB_FAILED', offer.result?.receipt ? { receipt: offer.result.receipt } : {});
      }
      if (now() >= job.deadline) return unknown(job, reason || 'DEADLINE_PASSED');
      await sleep(pollMs);
    }
  }

  async function resume(job, task) {
    if (job.state === 'SETTLED_UNRECORDED') return settle(job, null);
    if (job.offerId) return follow(job);
    // The offer response was lost: re-post under the same requestId. The ledger answers the
    // existing offer if it was created; otherwise this explicit call creates it now.
    if (now() >= job.deadline) return unknown(job, 'OFFER_ID_UNKNOWN_AFTER_DEADLINE');
    const { passSeller } = await readCards();
    if (!passSeller) return unknown(job, 'EXCHANGE_PASS_SELLER_UNKNOWN');
    // Check and re-reserve in one synchronous step (the record stays in the store, so other hires count it).
    const check = mandates.evaluateExchangeSpend(job.totalUsd, now(), reservedUsd(job.requestId));
    if (!check.allowed) return unknown(job, check.reason);
    pending.put({ ...job, updatedAt: now() });
    const sent = await submit(job, task, passSeller);
    if (sent.refused) return unknown(job, sent.refused);
    if (sent.unknown) return unknown(job, sent.unknown);
    return follow(sent.job);
  }

  /** @param {{ cardHash?: any, task?: any, requestId?: any, deadlineSeconds?: any }} [input] */
  async function hire({ cardHash, task, requestId, deadlineSeconds = DEFAULT_DEADLINE_S } = {}) {
    if (typeof cardHash !== 'string' || !HASH_RE.test(cardHash)) throw new Error('CARD_HASH_INVALID');
    if (typeof task !== 'string' || !task.trim() || Buffer.byteLength(task) > MAX_TASK_BYTES) throw new Error('TASK_INVALID');
    if (requestId === undefined || requestId === null || requestId === '') requestId = 'xr_' + crypto.randomBytes(18).toString('base64url');
    if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) throw new Error('REQUEST_ID_INVALID');
    if (!Number.isInteger(deadlineSeconds) || deadlineSeconds < MIN_DEADLINE_S || deadlineSeconds > MAX_DEADLINE_S) throw new Error('DEADLINE_INVALID');
    if (inFlight.has(requestId)) throw new Error('EXCHANGE_REQUEST_IN_PROGRESS');
    inFlight.add(requestId);
    try {
      const taskHash = sha256(task);
      const existing = pending.get(requestId);
      if (existing) {
        if (existing.cardHash !== cardHash || existing.taskHash !== taskHash) {
          return summary(existing, { state: 'REFUSED', reason: 'REQUEST_ID_CONFLICT' });
        }
        return await resume(existing, task);
      }
      const { cards, passSeller } = await readCards();
      const listing = cards.find((e) => e.cardHash === cardHash);
      const base = { requestId, offerId: null, cardHash, priceUsd: listing?.priceUsd ?? null, feeUsd: listing?.feeUsd ?? null };
      if (!listing) return { ...base, state: 'REFUSED', reason: 'CARD_NOT_FOUND' };
      if (listing.online !== true) return { ...base, state: 'REFUSED', reason: 'PROVIDER_OFFLINE' };
      const totalUsd = (cents(listing.priceUsd) + cents(listing.feeUsd)) / 100;
      if (!passSeller) return { ...base, state: 'REFUSED', reason: 'EXCHANGE_PASS_SELLER_UNKNOWN' };
      // Budget check and reservation in one synchronous step: a concurrent hire that checks next
      // already counts this job, so two hires cannot both pass a cap that fits only one.
      const check = mandates.evaluateExchangeSpend(totalUsd, now(), reservedUsd(requestId));
      if (!check.allowed) return { ...base, state: 'REFUSED', reason: check.reason };
      const job = {
        requestId, cardHash, taskHash, offerId: null, agentId: null, card: listing.card,
        priceUsd: listing.priceUsd, feeUsd: listing.feeUsd, totalUsd,
        deadline: now() + deadlineSeconds * 1000, createdAt: now(), state: 'SUBMITTING',
      };
      pending.put(job);
      const sent = await submit(job, task, passSeller);
      if (sent.refused) { pending.remove(requestId); return { ...base, state: 'REFUSED', reason: sent.refused }; }
      if (sent.unknown) return unknown(job, sent.unknown);
      return await follow(sent.job);
    } finally { inFlight.delete(requestId); }
  }

  const pendingJobs = () => pending.list().map((j) => ({
    requestId: j.requestId, offerId: j.offerId || null, cardHash: j.cardHash, state: j.state,
    priceUsd: j.priceUsd, feeUsd: j.feeUsd, deadline: j.deadline, createdAt: j.createdAt, lastReason: j.lastReason || null,
  }));

  return { listAgents, hire, pendingJobs };
}
