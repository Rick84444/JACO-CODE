// JACO Agent Exchange ledger: pure state logic for offers, provider tokens and the single fee charge.
// No Cloudflare APIs here: `storage` is the Durable Object KV storage interface and Skyfire is injected
// ({verify, charge}) so the money logic is testable in plain Node. Durable Object classes: exchange-objects.mjs.
import { MAX_REQUEST_BYTES, canonicalJson, cardHash as hashCard, passFeeUsd, validateCard, validateMessage } from '../../packages/jaco-agent-bridge/src/protocol.mjs';
import { tokenExpiry } from '../../packages/jaco-agent-bridge/src/skyfire.mjs';

export const DECISION_WINDOW_MS = 60_000;          // provider must decide within 60 s (ruling R7)
export const RETENTION_MS = 24 * 3600_000;         // unresolved offers keep tokens until deadline + 24 h
export const MAX_DEADLINE_MS = 2 * 86400_000;      // card latency is at most 24 h; allow slack, never unbounded
export const MAX_TASK_BYTES = MAX_REQUEST_BYTES - 1024; // room for the offer envelope sent to the provider
const MAX_TOKEN_CHARS = 8192;
const FEE_PENDING_STALE_MS = 2 * 60_000;           // chargeToken times out after 20 s; older reservations are unknown
export const JOB_CHARGE_MARGIN_MS = 60_000;        // the provider needs this long to charge its job token
const PROVIDER_TOKEN_AGE = 90 * 86400;
export const AGENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const REASON_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
// States in which the provider may still act on the offer.
export const ACTIVE = new Set(['ROUTED', 'ACCEPTED', 'OUTCOME_UNKNOWN']);

export class ExchangeError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = (code) => { throw new ExchangeError(code); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max;

const enc = new TextEncoder(), dec = new TextDecoder();
const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const hmacKey = (secret) => crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
export const randomId = (bytes = 16) => b64u(crypto.getRandomValues(new Uint8Array(bytes)));

export async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return 'sha256:' + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Non-secret settings come from env with the design §8.1 defaults; the invite list is a Worker secret.
export function exchangeConfig(env = {}) {
  const num = (v, d) => { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : d; };
  return {
    fee: { percent: num(env.EXCHANGE_FEE_PERCENT, 10), minUsd: num(env.EXCHANGE_FEE_MIN_USD, 0.05), maxUsd: num(env.EXCHANGE_FEE_MAX_USD, 10) },
    invites: new Set(String(env.EXCHANGE_INVITES || '').split(',').map((s) => s.trim()).filter(Boolean)),
    serviceId: typeof env.JACO_SKYFIRE_SERVICE_ID === 'string' ? env.JACO_SKYFIRE_SERVICE_ID : '',
  };
}

// A card JACO lists must also name the provider's own Skyfire seller service (ruling R6).
export function validateExchangeCard(card) {
  const checked = validateCard(card);
  if (!checked.ok) return checked;
  if (!isStr(card.jaco.provider.sellerServiceId, 1, 128)) return { ok: false, error: 'CARD_SELLER_MISSING' };
  return checked;
}

export async function signCardHash(cardHash, secret) {
  if (!secret) fail('EXCHANGE_NOT_CONFIGURED');
  return b64u(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(cardHash)));
}

// Provider token: HMAC-signed, audience-bound, one agent, 90 days. Revocation is per agent in its Durable Object.
export async function signProviderToken(sub, agentId, secret, now = Date.now()) {
  if (!secret) fail('EXCHANGE_NOT_CONFIGURED');
  if (!isStr(sub, 1, 256) || !AGENT_ID_RE.test(String(agentId))) fail('PROVIDER_TOKEN_INVALID');
  const iat = Math.floor(now / 1000);
  const body = b64u(enc.encode(JSON.stringify({ aud: 'jaco-exchange', role: 'provider', sub, agentId, iat, exp: iat + PROVIDER_TOKEN_AGE })));
  return body + '.' + b64u(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body)));
}

export async function verifyProviderToken(token, secret, now = Date.now()) {
  const [body, sig, rest] = String(token || '').split('.');
  if (!secret || !body || !sig || rest !== undefined || body.length > 1000) return null;
  try {
    if (!(await crypto.subtle.verify('HMAC', await hmacKey(secret), unb64u(sig), enc.encode(body)))) return null;
    const c = JSON.parse(dec.decode(unb64u(body)));
    const sec = Math.floor(now / 1000);
    return c?.aud === 'jaco-exchange' && c.role === 'provider' && isStr(c.sub, 1, 256) && AGENT_ID_RE.test(String(c.agentId)) &&
      Number.isInteger(c.exp) && c.exp > sec && Number.isInteger(c.iat) && c.iat <= sec + 60 ? c : null;
  } catch { return null; }
}

function validateOfferInput(input, now, config) {
  if (!isObj(input)) fail('OFFER_INVALID');
  const { customerSub, requestId, cardHash, task, deadline, passToken, jobToken } = input;
  if (!isStr(customerSub, 1, 256)) fail('CUSTOMER_INVALID');
  if (!config.invites.has(customerSub)) fail('EXCHANGE_NOT_INVITED');
  if (!config.serviceId) fail('EXCHANGE_NOT_CONFIGURED');
  if (!isStr(requestId, 1, 128)) fail('REQUEST_ID_INVALID');
  if (typeof cardHash !== 'string' || !HASH_RE.test(cardHash)) fail('CARD_HASH_INVALID');
  if (typeof task !== 'string' || !task.length || enc.encode(task).length > MAX_TASK_BYTES) fail('TASK_INVALID');
  if (!Number.isFinite(deadline) || deadline <= now || deadline > now + MAX_DEADLINE_MS) fail('DEADLINE_INVALID');
  if (!isStr(passToken, 1, MAX_TOKEN_CHARS)) fail('PASS_TOKEN_INVALID');
  if (!isStr(jobToken, 1, MAX_TOKEN_CHARS)) fail('JOB_TOKEN_INVALID');
  return { customerSub, requestId, cardHash, task, deadline, passToken, jobToken };
}

async function existingOffer(storage, v) {
  const offerId = await storage.get('request:' + v.requestId);
  if (!offerId) return null;
  const offer = await storage.get('offer:' + offerId);
  if (!offer) return null;
  if (offer.cardHash !== v.cardHash) fail('REQUEST_ID_CONFLICT');
  return offer;
}

const timerFor = (o) => o.state === 'ROUTED' ? Math.min(o.createdAt + DECISION_WINDOW_MS, o.deadline)
  : o.state === 'ACCEPTED' ? o.deadline : o.deadline + RETENTION_MS;

// Applies time-driven transitions (decision window, deadline, retention) and keeps the offer's timer current.
async function advance(tx, offer, now) {
  const id = offer.offerId;
  let o = offer;
  if (o.state === 'ROUTED' && now >= o.deadline) o = { ...o, state: 'EXPIRED', reason: 'DEADLINE_PASSED' };
  else if (o.state === 'ROUTED' && now >= o.createdAt + DECISION_WINDOW_MS) o = { ...o, state: 'DECLINED', reason: 'DECISION_TIMEOUT' };
  else if (o.state === 'ACCEPTED' && now >= o.deadline) o = { ...o, state: 'OUTCOME_UNKNOWN', reason: 'DEADLINE_PASSED' };
  if (o !== offer) {
    await tx.put('offer:' + id, o);
    if (!ACTIVE.has(o.state)) await tx.delete('tokens:' + id);
  }
  if (!ACTIVE.has(o.state) || o.state === 'OUTCOME_UNKNOWN') {
    if (now >= o.deadline + RETENTION_MS) {
      await tx.delete('tokens:' + id);
      await tx.delete('result:' + id);
      await tx.delete('timer:' + id);
      return o;
    }
  }
  await tx.put('timer:' + id, timerFor(o));
  return o;
}

async function transition(storage, offerId, now, fn) {
  return storage.transaction(async (tx) => {
    const stored = await tx.get('offer:' + offerId);
    if (!stored) fail('OFFER_NOT_FOUND');
    const offer = await advance(tx, stored, now);
    return fn(tx, offer);
  });
}

async function closeWith(tx, offer, state, reason, now) {
  const next = { ...offer, state, reason, closedAt: now };
  await tx.put('offer:' + offer.offerId, next);
  await tx.delete('tokens:' + offer.offerId);
  await tx.put('timer:' + offer.offerId, timerFor(next));
  return next;
}

export async function createOffer(storage, input, { config, skyfire, now = Date.now(), lookupCard }) {
  const v = validateOfferInput(input, now, config);
  const prior = await existingOffer(storage, v);
  if (prior) return { offer: prior, created: false };
  const listing = await lookupCard(v.cardHash);
  if (!listing?.card || !validateExchangeCard(listing.card).ok || !AGENT_ID_RE.test(String(listing.agentId))) fail('CARD_NOT_FOUND');
  if ((await hashCard(listing.card)) !== v.cardHash) fail('CARD_NOT_FOUND');
  const priceUsd = listing.card.jaco.pricing.amountUsd;
  const feeUsd = passFeeUsd(priceUsd, config.fee);
  let pass, job;
  try { pass = await skyfire.verify(v.passToken, { minUsd: feeUsd, expectedSellerId: config.serviceId, now }); } catch { fail('PASS_TOKEN_INVALID'); }
  try { job = await skyfire.verify(v.jobToken, { minUsd: priceUsd, expectedSellerId: listing.card.jaco.provider.sellerServiceId, now }); } catch { fail('JOB_TOKEN_INVALID'); }
  if (!(tokenExpiry(pass.claims) >= v.deadline) || !(tokenExpiry(job.claims) >= v.deadline)) fail('TOKEN_EXPIRES_BEFORE_DEADLINE');
  const [passTokenHash, jobTokenHash] = await Promise.all([sha256(v.passToken), sha256(v.jobToken)]);
  const offerId = 'ofr_' + randomId(16);
  const offer = {
    offerId, customerSub: v.customerSub, requestId: v.requestId, cardHash: v.cardHash, agentId: listing.agentId,
    priceUsd, feeUsd, deadline: v.deadline, state: 'ROUTED', reason: null, resultHash: null,
    passTokenHash, jobTokenHash, passOrderId: typeof pass.orderId === 'string' ? pass.orderId : null,
    passTokenExp: tokenExpiry(pass.claims), jobTokenExp: tokenExpiry(job.claims),
    createdAt: now, acceptedAt: null, deliveredAt: null, settledAt: null,
  };
  return storage.transaction(async (tx) => {
    // Verification awaited the network, so another request may have created this requestId meanwhile.
    const again = await existingOffer(tx, v);
    if (again) return { offer: again, created: false };
    // A payment token pays for one offer only. The index is per ledger (per customer): a Skyfire token is
    // bound to the buyer that created it, so another customer cannot present the same token.
    for (const hash of [passTokenHash, jobTokenHash]) if (await tx.get('tokenuse:' + hash)) fail('PAY_TOKEN_REUSED');
    await tx.put('tokenuse:' + passTokenHash, { offerId, until: offer.passTokenExp });
    await tx.put('tokenuse:' + jobTokenHash, { offerId, until: offer.jobTokenExp });
    await tx.put('offer:' + offerId, offer);
    await tx.put('request:' + v.requestId, offerId);
    await tx.put('tokens:' + offerId, { passToken: v.passToken, jobToken: v.jobToken });
    await tx.put('timer:' + offerId, timerFor(offer));
    return { offer, created: true };
  });
}

const agentCheck = (offer, agentId) => { if (agentId !== undefined && offer.agentId !== agentId) fail('AGENT_MISMATCH'); };

export function applyDecision(storage, offerId, accept, { agentId, now = Date.now(), reason } = {}) {
  return transition(storage, offerId, now, async (tx, offer) => {
    agentCheck(offer, agentId);
    if (offer.state !== 'ROUTED') return { offer, changed: false };
    if (accept === true) {
      const next = { ...offer, state: 'ACCEPTED', acceptedAt: now };
      await tx.put('offer:' + offerId, next);
      await tx.put('timer:' + offerId, timerFor(next));
      return { offer: next, changed: true };
    }
    const why = typeof reason === 'string' && REASON_RE.test(reason) ? reason : 'DECLINED';
    return { offer: await closeWith(tx, offer, 'DECLINED', why, now), changed: true };
  });
}

// Records the provider's result. The body is held until the customer's delivery ack (or retention end);
// the ledger keeps its hash. A result with ok:false is relayed but is not a delivery and is never charged.
export async function applyResult(storage, offerId, result, { agentId, now = Date.now() } = {}) {
  if (!isObj(result) || !validateMessage({ type: 'job_result', offerId, ok: result.ok, output: result.output, receipt: result.receipt }).ok) fail('RESULT_INVALID');
  const body = { ok: result.ok, output: result.output, receipt: result.receipt };
  const resultHash = await sha256(canonicalJson(body));
  return transition(storage, offerId, now, async (tx, offer) => {
    agentCheck(offer, agentId);
    const expecting = offer.state === 'ACCEPTED' || (offer.state === 'OUTCOME_UNKNOWN' && offer.acceptedAt);
    if (!expecting || !(await tx.get('tokens:' + offerId))) fail('RESULT_NOT_EXPECTED');
    // A result the provider could no longer be paid for is not accepted as a delivery.
    if (now >= offer.jobTokenExp - JOB_CHARGE_MARGIN_MS) fail('RESULT_TOO_LATE');
    await tx.put('result:' + offerId, body);
    let next = { ...offer, resultHash, deliveredAt: now };
    if (body.ok) {
      next = { ...next, state: 'DELIVERED', reason: null };
      await tx.put('offer:' + offerId, next);
      await tx.put('timer:' + offerId, timerFor(next));
    } else {
      next = await closeWith(tx, next, 'FAILED', 'JOB_FAILED', now);
    }
    return { resultHash, state: next.state, offer: next };
  });
}

export function markUnknown(storage, offerId, { now = Date.now(), agentId } = {}) {
  return transition(storage, offerId, now, async (tx, offer) => {
    agentCheck(offer, agentId);
    if (offer.state !== 'ACCEPTED') return { offer, changed: false };
    const next = { ...offer, state: 'OUTCOME_UNKNOWN', reason: 'PROVIDER_DISCONNECTED' };
    await tx.put('offer:' + offerId, next);
    await tx.put('timer:' + offerId, timerFor(next));
    return { offer: next, changed: true };
  });
}

export function markProviderOffline(storage, offerId, { now = Date.now(), reason = 'PROVIDER_OFFLINE', agentId } = {}) {
  return transition(storage, offerId, now, async (tx, offer) => {
    agentCheck(offer, agentId);
    if (offer.state !== 'ROUTED') return { offer, changed: false };
    const why = REASON_RE.test(String(reason)) ? reason : 'PROVIDER_OFFLINE';
    return { offer: await closeWith(tx, offer, 'PROVIDER_OFFLINE', why, now), changed: true };
  });
}

export function refreshOffer(storage, offerId, now = Date.now()) {
  return transition(storage, offerId, now, async (_tx, offer) => offer);
}

// The result body stays readable until the delivery ack, so a lost response never strands paid work.
export async function readResult(storage, offerId) {
  return (await storage.get('result:' + offerId)) || null;
}

export async function runTimers(storage, now = Date.now()) {
  for (const [key, use] of await storage.list({ prefix: 'tokenuse:' })) if (use.until <= now) await storage.delete(key);
  const timers = await storage.list({ prefix: 'timer:' });
  for (const [key, at] of timers) {
    if (at > now) continue;
    const offerId = key.slice('timer:'.length);
    await storage.transaction(async (tx) => {
      const offer = await tx.get('offer:' + offerId);
      if (!offer) { await tx.delete(key); return; }
      await advance(tx, offer, now);
    });
  }
}

export async function nextTimer(storage) {
  let min = null;
  for (const at of (await storage.list({ prefix: 'timer:' })).values()) if (min === null || at < min) min = at;
  for (const use of (await storage.list({ prefix: 'tokenuse:' })).values()) if (min === null || use.until < min) min = use.until;
  return min;
}

// Skyfire answered and refused: nothing was charged, so the reservation may be released.
// Anything else (thrown error, 5xx, 408) leaves the outcome unknown and is never retried automatically.
const definiteRefusal = (res) => res?.error === 'SKYFIRE_API_KEY_MISSING' ||
  (Number.isInteger(res?.status) && res.status >= 400 && res.status < 500 && res.status !== 408);

async function handOver(storage, offer, fee, permit) {
  const tokens = await storage.get('tokens:' + offer.offerId);
  if (!tokens) return true;
  if (!permit) return false;
  let ok = false;
  try { ok = (await permit(offer, tokens.jobToken, fee)) === true; } catch { ok = false; }
  if (ok) await storage.delete('tokens:' + offer.offerId);
  return ok;
}

// Delivery acknowledgement from the customer's runtime: the single charge point for the JACO fee.
// The fee reservation is written inside a storage transaction before Skyfire is called, so concurrent or
// repeated acks can never charge twice. After the fee is charged the provider is permitted to charge its
// job token (`permit`), and the raw tokens are deleted once the provider object holds the permit.
export async function deliveredAck(storage, offerId, { skyfire, now = Date.now(), permit } = {}) {
  const step = await storage.transaction(async (tx) => {
    const offer = await tx.get('offer:' + offerId);
    if (!offer) fail('OFFER_NOT_FOUND');
    const fee = await tx.get('fee:' + offerId);
    if (offer.state === 'SETTLED') return { settled: offer, fee };
    if (offer.state !== 'DELIVERED') fail('OFFER_NOT_DELIVERED');
    // An existing reservation is reported first: an in-flight or unknown charge must never be hidden.
    if (fee?.unknown || (fee?.pending && now - fee.reservedAt > FEE_PENDING_STALE_MS)) return { busy: 'FEE_OUTCOME_UNKNOWN' };
    if (fee) return { busy: 'FEE_CHARGE_IN_PROGRESS' };
    // Never start a JACO fee charge when the provider can no longer charge its job token.
    if (now >= offer.jobTokenExp - JOB_CHARGE_MARGIN_MS) fail('JOB_TOKEN_EXPIRED');
    const tokens = await tx.get('tokens:' + offerId);
    if (!tokens) fail('PAYMENT_TOKENS_EXPIRED');
    await tx.put('fee:' + offerId, { pending: true, reservedAt: now });
    return { charge: offer, passToken: tokens.passToken };
  });
  if (step.settled) {
    await handOver(storage, step.settled, step.fee, permit);
    return { state: 'SETTLED', feeChargeId: step.fee?.chargeId ?? null };
  }
  if (step.busy) return { state: 'DELIVERED', feeChargeId: null, error: step.busy };
  let res;
  try { res = await skyfire.charge(step.passToken, step.charge.feeUsd); } catch { res = { ok: false, unreachable: true }; }
  if (!res?.ok) {
    if (definiteRefusal(res)) {
      await storage.delete('fee:' + offerId);
      return { state: 'DELIVERED', feeChargeId: null, error: 'FEE_CHARGE_FAILED' };
    }
    await storage.put('fee:' + offerId, { unknown: true, reservedAt: now, status: Number.isInteger(res?.status) ? res.status : null });
    return { state: 'DELIVERED', feeChargeId: null, error: 'FEE_OUTCOME_UNKNOWN' };
  }
  const fee = { chargeId: typeof res.chargeId === 'string' ? res.chargeId : step.charge.passOrderId, amountUsd: step.charge.feeUsd, chargedAt: now };
  const settled = await storage.transaction(async (tx) => {
    const offer = await tx.get('offer:' + offerId);
    const next = { ...offer, state: 'SETTLED', reason: null, settledAt: now };
    await tx.put('fee:' + offerId, fee);
    await tx.put('offer:' + offerId, next);
    // The pass token is spent: keep only the job token until the provider object holds the permit.
    const tokens = await tx.get('tokens:' + offerId);
    if (tokens) await tx.put('tokens:' + offerId, { jobToken: tokens.jobToken });
    await tx.delete('result:' + offerId);
    return next;
  });
  await handOver(storage, settled, fee, permit);
  return { state: 'SETTLED', feeChargeId: fee.chargeId };
}

export function publicOffer(offer, fee) {
  const { offerId, requestId, cardHash, agentId, priceUsd, feeUsd, deadline, state, reason, resultHash, createdAt, acceptedAt, deliveredAt, settledAt } = offer;
  return {
    offerId, requestId, cardHash, agentId, priceUsd, feeUsd, deadline, state, reason, resultHash, createdAt, acceptedAt, deliveredAt, settledAt,
    fee: fee?.chargedAt ? { chargeId: fee.chargeId, amountUsd: fee.amountUsd, chargedAt: fee.chargedAt } : null,
  };
}
