// JACO Agent Exchange Durable Objects (design §5.1): one ledger per customer account (`ledger:<sub>`), one provider
// object per agent (`agent:<agentId>`, hibernating WebSocket), one directory (`directory`). Reached only through
// internal `https://internal/...` fetches; public routes live in exchange.mjs. State logic: exchange-ledger.mjs.
import { MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES, cardHash, passFeeUsd, validateMessage } from '../../packages/jaco-agent-bridge/src/protocol.mjs';
import { verifyPayToken, chargeToken } from '../../packages/jaco-agent-bridge/src/skyfire.mjs';
import {
  ACTIVE, AGENT_ID_RE, RETENTION_MS, ExchangeError, applyDecision, applyResult, createOffer, deliveredAck, exchangeConfig,
  markProviderOffline, markUnknown, nextTimer, publicOffer, randomId, refreshOffer, runTimers, signCardHash, readResult,
  validateExchangeCard,
} from './exchange-ledger.mjs';

const OFFER_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_EVENT_BYTES = MAX_RESPONSE_BYTES + 8192;
const STATUS = {
  EXCHANGE_NOT_INVITED: 403, LEDGER_OWNER_MISMATCH: 403, AGENT_MISMATCH: 403, AGENT_REVOKED: 403, AGENT_OWNER_MISMATCH: 403,
  OFFER_NOT_FOUND: 404, CARD_NOT_FOUND: 404, NOT_FOUND: 404,
  REQUEST_ID_CONFLICT: 409, OFFER_NOT_DELIVERED: 409, RESULT_NOT_EXPECTED: 409, CARD_ALREADY_PUBLISHED: 409,
  PAYMENT_TOKENS_EXPIRED: 410, JOB_TOKEN_EXPIRED: 410, PAY_TOKEN_REUSED: 409, RESULT_TOO_LATE: 409, REQUEST_TOO_LARGE: 413, EXCHANGE_NOT_CONFIGURED: 503,
};
const json = (payload, status = 200) => Response.json(payload, { status, headers: { 'cache-control': 'no-store' } });
const failure = (code) => json({ error: code }, STATUS[code] || 400);
const errorResponse = (e) => e instanceof ExchangeError ? failure(e.code) : json({ error: 'EXCHANGE_INTERNAL_ERROR' }, 500);
async function readJson(request, max) {
  const raw = await request.text();
  if (raw.length > max) throw new ExchangeError('REQUEST_TOO_LARGE');
  try { return JSON.parse(raw); } catch { throw new ExchangeError('INVALID_JSON'); }
}
const stub = (ns, name) => ns.get(ns.idFromName(name));
const post = (target, path, body) => target.fetch('https://internal' + path, { method: 'POST', body: JSON.stringify(body) });
const answer = async (res) => ({ ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) });

// Real Skyfire, wired per token: the exchange passes the expected seller explicitly, so only SKYFIRE_ENV is
// forwarded (an unrelated SKYFIRE_SELLER_SERVICE_ID for the repo scan must not affect exchange tokens).
function realSkyfire(obj) {
  const env = { SKYFIRE_ENV: obj.env.SKYFIRE_ENV };
  const fetchImpl = (...a) => obj.fetchImpl(...a);
  return {
    verify: (token, { minUsd, expectedSellerId, now }) => verifyPayToken(token, { env, fetchImpl, now, minUsd, expectedSellerId }),
    charge: (token, amountUsd) => chargeToken(token, amountUsd, { apiKey: obj.env.JACO_SKYFIRE_API_KEY, fetchImpl }),
  };
}

class ExchangeObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env || {};
    this.now = () => Date.now();          // tests replace the clock
    this.fetchImpl = (...a) => fetch(...a);
    this.skyfire = null;                  // tests inject {verify, charge}; production uses realSkyfire
  }
  get sky() { return this.skyfire || realSkyfire(this); }
  ledger(sub) { return stub(this.env.EXCHANGE_LEDGERS, 'ledger:' + sub); }
  provider(agentId) { return stub(this.env.EXCHANGE_PROVIDERS, 'agent:' + agentId); }
  directory() { return stub(this.env.EXCHANGE_DIRECTORY, 'directory'); }
}

export class JacoExchangeLedger extends ExchangeObject {
  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/offer' && request.method === 'POST') return await this.offer(await readJson(request, MAX_REQUEST_BYTES + 32 * 1024));
      if (url.pathname === '/provider-event' && request.method === 'POST') return await this.providerEvent(await readJson(request, MAX_EVENT_BYTES));
      const view = url.pathname.match(/^\/offer\/([^/]+)$/);
      if (view && request.method === 'GET' && OFFER_ID_RE.test(view[1])) return await this.view(view[1]);
      const done = url.pathname.match(/^\/delivered\/([^/]+)$/);
      if (done && request.method === 'POST' && OFFER_ID_RE.test(done[1])) return await this.delivered(done[1]);
      return failure('NOT_FOUND');
    } catch (e) { return errorResponse(e); }
  }

  async offer(body) {
    const s = this.ctx.storage, now = this.now();
    const owner = await s.get('owner');
    if (owner && owner !== body?.customerSub) return failure('LEDGER_OWNER_MISMATCH');
    const { offer, created } = await createOffer(s, body, {
      config: exchangeConfig(this.env), skyfire: this.sky, now, lookupCard: (hash) => this.lookupCard(hash),
    });
    if (!owner) await s.put('owner', offer.customerSub);
    if (!created) {
      const current = await s.get('offer:' + offer.offerId);
      return json({ ...publicOffer(current, await s.get('fee:' + offer.offerId)), created: false });
    }
    let current = offer;
    try {
      const routed = await answer(await post(this.provider(offer.agentId), '/route-offer', {
        offerId: offer.offerId, customerSub: offer.customerSub, agentId: offer.agentId, cardHash: offer.cardHash,
        task: body.task, priceUsd: offer.priceUsd, deadline: offer.deadline,
      }));
      if (!routed.ok) current = (await markProviderOffline(s, offer.offerId, { now, reason: routed.body.error })).offer;
    } catch {
      // Unknown whether the provider saw the offer: leave it ROUTED; the decision window closes it.
    }
    await this.reschedule();
    return json({ ...publicOffer(current, null), created: true }, 201);
  }

  async lookupCard(hash) {
    const res = await this.directory().fetch('https://internal/card/' + encodeURIComponent(hash));
    return res.ok ? res.json() : null;
  }

  async view(offerId) {
    const s = this.ctx.storage;
    if (!(await s.get('offer:' + offerId))) return failure('OFFER_NOT_FOUND');
    const offer = await refreshOffer(s, offerId, this.now());
    const result = await readResult(s, offerId);
    await this.reschedule();
    return json({ ...publicOffer(offer, await s.get('fee:' + offerId)), ...(result ? { result } : {}) });
  }

  async delivered(offerId) {
    const out = await deliveredAck(this.ctx.storage, offerId, {
      skyfire: this.sky, now: this.now(), permit: (offer, jobToken, fee) => this.permit(offer, jobToken, fee),
    });
    await this.reschedule();
    if (out.error) return json(out, out.error === 'FEE_CHARGE_FAILED' ? 502 : 409);
    return json(out);
  }

  async permit(offer, jobToken, fee) {
    const res = await post(this.provider(offer.agentId), '/charge-permitted', {
      offerId: offer.offerId, agentId: offer.agentId, jobToken, priceUsd: offer.priceUsd,
      receipt: {
        offerId: offer.offerId, cardHash: offer.cardHash, priceUsd: offer.priceUsd, feeUsd: offer.feeUsd, feeChargeId: fee?.chargeId ?? null,
        resultHash: offer.resultHash, acceptedAt: offer.acceptedAt, deliveredAt: offer.deliveredAt, settledAt: offer.settledAt,
      },
    });
    return res.ok;
  }

  async providerEvent(ev) {
    const s = this.ctx.storage, now = this.now();
    if (!ev || typeof ev.offerId !== 'string' || !OFFER_ID_RE.test(ev.offerId) || !AGENT_ID_RE.test(String(ev.agentId))) return failure('EVENT_INVALID');
    const offer = await s.get('offer:' + ev.offerId);
    if (!offer) return failure('OFFER_NOT_FOUND');
    if (offer.agentId !== ev.agentId) return failure('AGENT_MISMATCH');
    const opts = { now, agentId: ev.agentId };
    let out;
    if (ev.kind === 'decision') out = { state: (await applyDecision(s, ev.offerId, ev.accept === true, { ...opts, reason: ev.reason })).offer.state };
    else if (ev.kind === 'result') { const r = await applyResult(s, ev.offerId, ev.result, opts); out = { state: r.state, resultHash: r.resultHash }; }
    else if (ev.kind === 'closed') {
      const r = offer.state === 'ROUTED' ? await markProviderOffline(s, ev.offerId, { ...opts, reason: 'PROVIDER_DISCONNECTED' })
        : await markUnknown(s, ev.offerId, opts);
      out = { state: r.offer.state };
    } else return failure('EVENT_INVALID');
    await this.reschedule();
    return json(out);
  }

  async alarm() {
    await runTimers(this.ctx.storage, this.now());
    await this.reschedule();
  }

  async reschedule() {
    const s = this.ctx.storage;
    const at = await nextTimer(s);
    if (at === null) { await s.deleteAlarm?.(); return; }
    if ((await s.getAlarm?.()) !== at) await s.setAlarm(at);
  }
}

export class JacoExchangeProvider extends ExchangeObject {
  sockets() { return this.ctx.getWebSockets().filter((ws) => ws.deserializeAttachment()?.role === 'provider'); }
  async current() {
    const sid = await this.ctx.storage.get('session');
    if (!sid) return null;
    return this.sockets().find((ws) => ws.deserializeAttachment().sessionId === sid) || null;
  }
  send(ws, value) { try { ws.send(JSON.stringify(value)); return true; } catch { return false; } }

  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/ws') return await this.connect(request);
      if (request.method !== 'POST') return failure('NOT_FOUND');
      if (url.pathname === '/route-offer') return await this.routeOffer(await readJson(request, MAX_REQUEST_BYTES + 8192));
      if (url.pathname === '/charge-permitted') return await this.chargePermitted(await readJson(request, 32 * 1024));
      if (url.pathname === '/revoke') return await this.revoke();
      return failure('NOT_FOUND');
    } catch (e) { return errorResponse(e); }
  }

  // Called by the public route after it verified the provider token; identity arrives in internal headers.
  async connect(request) {
    const s = this.ctx.storage, now = this.now();
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'UPGRADE_REQUIRED' }, 426);
    const agentId = request.headers.get('x-jaco-exchange-agent') || '';
    const sub = request.headers.get('x-jaco-exchange-sub') || '';
    const expiresAt = Number(request.headers.get('x-jaco-exchange-token-exp') || 0) * 1000;
    if (!AGENT_ID_RE.test(agentId) || !sub || sub.length > 256) return json({ error: 'PROVIDER_INVALID' }, 403);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return json({ error: 'PROVIDER_TOKEN_EXPIRED' }, 403);
    if (await s.get('revoked')) return failure('AGENT_REVOKED');
    const agent = await s.get('agent');
    if (agent && (agent.ownerSub !== sub || agent.agentId !== agentId)) return failure('AGENT_OWNER_MISMATCH');
    if (!agent) await s.put('agent', { agentId, ownerSub: sub, createdAt: now });
    // One live socket per agent: the newest replaces older ones; their later close events are ignored.
    for (const ws of this.sockets()) ws.close(4001, 'Provider replaced');
    const sessionId = randomId(16);
    await s.put('session', sessionId);
    const attachment = { role: 'provider', agentId, sub, sessionId, expiresAt, ready: false };
    if (this.ctx.upgrade) return this.ctx.upgrade(attachment); // test/adapter hook, as in JacoLinkRoom
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async routeOffer(body) {
    const s = this.ctx.storage, now = this.now();
    if (await s.get('revoked')) return failure('AGENT_REVOKED');
    const agent = await s.get('agent');
    if (!agent || agent.agentId !== body?.agentId) return json({ error: 'PROVIDER_OFFLINE' }, 409);
    const card = await s.get('card');
    if (!card || card.cardHash !== body.cardHash) return json({ error: 'CARD_VERSION_CHANGED' }, 409);
    const ws = await this.current();
    const info = ws?.deserializeAttachment();
    if (!ws || !info.ready || info.expiresAt <= now) return json({ error: 'PROVIDER_OFFLINE' }, 409);
    const msg = { type: 'offer', offerId: body.offerId, cardHash: body.cardHash, task: body.task, priceUsd: body.priceUsd, deadline: body.deadline };
    if (!validateMessage(msg).ok || typeof body.customerSub !== 'string') return failure('OFFER_INVALID');
    await s.put('offer:' + body.offerId, { customerSub: body.customerSub, deadline: body.deadline, state: 'ROUTED' });
    if (!this.send(ws, msg)) { await s.delete('offer:' + body.offerId); return json({ error: 'PROVIDER_OFFLINE' }, 409); }
    await this.scheduleCleanup();
    return json({ routed: true });
  }

  // The ledger charged the JACO fee; the provider may now charge its job token. Held durably until the bridge
  // echoes `charge_permitted {offerId}`; a repeated permit for the same offer is never sent twice.
  async chargePermitted(body) {
    const s = this.ctx.storage, now = this.now();
    if (typeof body?.offerId !== 'string' || !OFFER_ID_RE.test(body.offerId) || typeof body.jobToken !== 'string') return failure('PERMIT_INVALID');
    const agent = await s.get('agent');
    if (!agent || agent.agentId !== body.agentId) return failure('AGENT_MISMATCH');
    if (await s.get('permit:' + body.offerId)) return json({ ok: true, duplicate: true });
    const permit = { jobToken: body.jobToken, priceUsd: body.priceUsd, receipt: body.receipt, at: now };
    await s.put('permit:' + body.offerId, permit);
    await s.delete('offer:' + body.offerId);
    await this.scheduleCleanup();
    const ws = await this.current();
    if (ws?.deserializeAttachment().ready) this.sendPermit(ws, body.offerId, permit);
    return json({ ok: true });
  }
  sendPermit(ws, offerId, p) {
    return this.send(ws, { type: 'charge_permitted', offerId, jobToken: p.jobToken, priceUsd: p.priceUsd, receipt: p.receipt });
  }

  async revoke() {
    const s = this.ctx.storage;
    await s.put('revoked', true);
    for (const ws of this.sockets()) ws.close(4003, 'Agent revoked');
    await s.delete('session');
    const agent = await s.get('agent');
    if (agent) await post(this.directory(), '/revoke', { agentId: agent.agentId });
    await this.closeOffers(agent);
    return json({ revoked: true });
  }

  async webSocketMessage(ws, raw) {
    const s = this.ctx.storage;
    if (typeof raw !== 'string' || raw.length > MAX_EVENT_BYTES) { ws.close(1009, 'Message too large'); return; }
    const info = ws.deserializeAttachment();
    if (info?.role !== 'provider') return;
    if (info.sessionId !== (await s.get('session'))) { ws.close(4001, 'Provider replaced'); return; }
    if (info.expiresAt <= this.now()) { ws.close(4003, 'Credential expired'); await this.webSocketClose(ws); return; }
    let msg;
    try { msg = JSON.parse(raw); } catch { this.send(ws, { type: 'error', error: 'INVALID_JSON' }); return; }
    const valid = validateMessage(msg);
    if (!valid.ok) { this.send(ws, { type: 'error', error: valid.error }); return; }
    try {
      if (valid.type === 'provider_hello') return await this.hello(ws, info, msg);
      if (!info.ready) { this.send(ws, { type: 'error', error: 'PROVIDER_HELLO_REQUIRED' }); return; }
      if (valid.type === 'offer_decision') return await this.decision(ws, info, msg);
      if (valid.type === 'job_result') return await this.result(ws, info, msg);
      if (valid.type === 'charge_permitted') return await this.permitReceived(msg.offerId);
      this.send(ws, { type: 'error', error: 'MESSAGE_NOT_EXPECTED' });
    } catch {
      this.send(ws, { type: 'error', offerId: msg.offerId, error: 'EXCHANGE_OUTCOME_UNKNOWN' });
    }
  }

  async hello(ws, info, msg) {
    const s = this.ctx.storage;
    if (msg.agentId !== info.agentId) { this.send(ws, { type: 'error', error: 'AGENT_MISMATCH' }); return; }
    let listing;
    if (msg.card !== undefined) {
      const checked = validateExchangeCard(msg.card);
      if (!checked.ok) { this.send(ws, { type: 'error', error: checked.error }); return; }
      const hash = await cardHash(msg.card);
      if (hash !== msg.cardHash) { this.send(ws, { type: 'error', error: 'CARD_HASH_MISMATCH' }); return; }
      const res = await answer(await post(this.directory(), '/publish', { agentId: info.agentId, ownerSub: info.sub, card: msg.card }));
      if (!res.ok) { this.send(ws, { type: 'error', error: res.body.error || 'CARD_NOT_PUBLISHED' }); return; }
      await s.put('card', { cardHash: hash, card: msg.card });
      listing = res.body;
    } else {
      const stored = await s.get('card');
      if (!stored || stored.cardHash !== msg.cardHash) { this.send(ws, { type: 'error', error: 'CARD_REQUIRED' }); return; }
      const res = await answer(await post(this.directory(), '/online', { agentId: info.agentId, online: true }));
      if (!res.ok) { this.send(ws, { type: 'error', error: res.body.error || 'CARD_NOT_PUBLISHED' }); return; }
      listing = res.body;
    }
    ws.serializeAttachment({ ...info, ready: true });
    this.send(ws, { type: 'provider_ready', agentId: info.agentId, cardHash: listing.cardHash, priceUsd: listing.priceUsd, feeUsd: listing.feeUsd, jacoSignature: listing.jacoSignature });
    for (const [key, p] of await s.list({ prefix: 'permit:' })) if (p.jobToken) this.sendPermit(ws, key.slice('permit:'.length), p);
  }

  async track(offerId, entry, state) {
    if (ACTIVE.has(state)) await this.ctx.storage.put('offer:' + offerId, { ...entry, state });
    else await this.ctx.storage.delete('offer:' + offerId);
  }

  async decision(ws, info, msg) {
    const entry = await this.ctx.storage.get('offer:' + msg.offerId);
    if (!entry) { this.send(ws, { type: 'offer_closed', offerId: msg.offerId, state: 'UNKNOWN_OFFER' }); return; }
    const res = await answer(await post(this.ledger(entry.customerSub), '/provider-event', {
      kind: 'decision', offerId: msg.offerId, agentId: info.agentId, accept: msg.accept, reason: msg.reason,
    }));
    if (!res.ok) { this.send(ws, { type: 'error', offerId: msg.offerId, error: res.body.error || 'DECISION_NOT_RECORDED' }); return; }
    await this.track(msg.offerId, entry, res.body.state);
    // The bridge starts work only on this confirmation.
    if (res.body.state === 'ACCEPTED') this.send(ws, { type: 'offer_confirmed', offerId: msg.offerId, state: 'ACCEPTED' });
    else this.send(ws, { type: 'offer_closed', offerId: msg.offerId, state: res.body.state });
  }

  async result(ws, info, msg) {
    const entry = await this.ctx.storage.get('offer:' + msg.offerId);
    if (!entry) { this.send(ws, { type: 'result_rejected', offerId: msg.offerId, error: 'RESULT_NOT_EXPECTED' }); return; }
    const res = await answer(await post(this.ledger(entry.customerSub), '/provider-event', {
      kind: 'result', offerId: msg.offerId, agentId: info.agentId, result: { ok: msg.ok, output: msg.output, receipt: msg.receipt },
    }));
    if (!res.ok) { this.send(ws, { type: 'result_rejected', offerId: msg.offerId, error: res.body.error || 'RESULT_NOT_RECORDED' }); return; }
    await this.track(msg.offerId, entry, res.body.state);
    this.send(ws, { type: 'result_ack', offerId: msg.offerId, state: res.body.state, resultHash: res.body.resultHash });
  }

  async permitReceived(offerId) {
    const s = this.ctx.storage;
    const p = await s.get('permit:' + offerId);
    if (p?.jobToken) await s.put('permit:' + offerId, { acked: true, at: p.at });
  }

  async closeOffers(agent) {
    const s = this.ctx.storage;
    if (!agent) return;
    for (const [key, entry] of await s.list({ prefix: 'offer:' })) {
      const offerId = key.slice('offer:'.length);
      try {
        const res = await answer(await post(this.ledger(entry.customerSub), '/provider-event', { kind: 'closed', offerId, agentId: agent.agentId }));
        if (res.ok) await this.track(offerId, entry, res.body.state);
        else if (res.status === 404) await s.delete(key);
      } catch { /* the ledger's deadline alarm resolves the offer */ }
    }
  }

  async webSocketClose(ws) {
    const s = this.ctx.storage;
    const info = ws.deserializeAttachment();
    if (info?.role !== 'provider') return;
    const sid = await s.get('session');
    if (!sid || sid !== info.sessionId) return; // a replaced socket: the running offers belong to the new one
    await s.delete('session');
    const agent = await s.get('agent');
    if (agent) await post(this.directory(), '/online', { agentId: agent.agentId, online: false }).catch(() => {});
    await this.closeOffers(agent);
  }
  webSocketError(ws) { return this.webSocketClose(ws); }

  async scheduleCleanup() {
    const s = this.ctx.storage;
    if (!(await s.getAlarm?.())) await s.setAlarm(this.now() + 3600_000);
  }
  // Bounded retention: unacknowledged permits and offer entries go after 24 h, acknowledgement markers after 7 days.
  async alarm() {
    const s = this.ctx.storage, now = this.now();
    let left = 0;
    for (const [key, p] of await s.list({ prefix: 'permit:' })) {
      if (now - p.at > (p.jobToken ? RETENTION_MS : 7 * 86400_000)) await s.delete(key); else left++;
    }
    for (const [key, e] of await s.list({ prefix: 'offer:' })) {
      if (now > e.deadline + RETENTION_MS) await s.delete(key); else left++;
    }
    if (left) await s.setAlarm(now + 3600_000);
  }
}

export class JacoExchangeDirectory extends ExchangeObject {
  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/cards' && request.method === 'GET') return await this.cards();
      const one = url.pathname.match(/^\/card\/([^/]+)$/);
      if (one && request.method === 'GET') return await this.card(decodeURIComponent(one[1]));
      if (request.method !== 'POST') return failure('NOT_FOUND');
      const body = await readJson(request, 64 * 1024);
      if (!AGENT_ID_RE.test(String(body?.agentId))) return failure('AGENT_INVALID');
      if (url.pathname === '/publish') return await this.publish(body);
      if (url.pathname === '/online') return await this.online(body);
      if (url.pathname === '/revoke') return await this.revoke(body);
      return failure('NOT_FOUND');
    } catch (e) { return errorResponse(e); }
  }

  async listing(entry, agent) {
    const priceUsd = entry.card.jaco.pricing.amountUsd;
    return {
      cardHash: entry.cardHash, card: entry.card, priceUsd, feeUsd: passFeeUsd(priceUsd, exchangeConfig(this.env).fee),
      online: agent.online === true, jacoSignature: await signCardHash(entry.cardHash, this.env.EXCHANGE_SIGNING_KEY),
    };
  }

  async publish({ agentId, ownerSub, card }) {
    const s = this.ctx.storage;
    const checked = validateExchangeCard(card);
    if (!checked.ok) return failure(checked.error);
    if (typeof ownerSub !== 'string' || !ownerSub) return failure('PROVIDER_INVALID');
    const agent = await s.get('agent:' + agentId);
    if (agent?.revoked) return failure('AGENT_REVOKED');
    if (agent && agent.ownerSub !== ownerSub) return failure('AGENT_OWNER_MISMATCH');
    const hash = await cardHash(card);
    const taken = await s.get('card:' + hash);
    if (taken && taken.agentId !== agentId) return failure('CARD_ALREADY_PUBLISHED');
    if (agent?.cardHash && agent.cardHash !== hash) await s.delete('card:' + agent.cardHash); // new version supersedes
    const entry = { cardHash: hash, card, agentId, publishedAt: taken?.publishedAt ?? this.now() };
    const next = { agentId, ownerSub, cardHash: hash, online: true, revoked: false };
    await s.put('card:' + hash, entry);
    await s.put('agent:' + agentId, next);
    return json(await this.listing(entry, next));
  }

  async online({ agentId, online }) {
    const s = this.ctx.storage;
    const agent = await s.get('agent:' + agentId);
    if (!agent || agent.revoked || !agent.cardHash) return failure('CARD_NOT_FOUND');
    const next = { ...agent, online: online === true };
    await s.put('agent:' + agentId, next);
    const entry = await s.get('card:' + agent.cardHash);
    return json(entry ? await this.listing(entry, next) : { online: next.online });
  }

  async revoke({ agentId }) {
    const s = this.ctx.storage;
    const agent = await s.get('agent:' + agentId);
    if (agent?.cardHash) await s.delete('card:' + agent.cardHash);
    await s.put('agent:' + agentId, { ...(agent || { agentId }), cardHash: null, online: false, revoked: true });
    return json({ revoked: true });
  }

  async live(entry) {
    const agent = await this.ctx.storage.get('agent:' + entry.agentId);
    return agent && !agent.revoked && agent.cardHash === entry.cardHash ? agent : null;
  }

  async cards() {
    const out = [];
    const entries = [...(await this.ctx.storage.list({ prefix: 'card:' })).values()].sort((a, b) => a.publishedAt - b.publishedAt);
    for (const entry of entries) {
      const agent = await this.live(entry);
      if (agent) out.push(await this.listing(entry, agent));
    }
    // The customer runtime mints its pass token (the JACO fee) for this seller service; it is public.
    return json({ passSellerServiceId: exchangeConfig(this.env).serviceId, cards: out });
  }

  async card(hash) {
    const entry = await this.ctx.storage.get('card:' + hash);
    const agent = entry && await this.live(entry);
    if (!agent) return failure('CARD_NOT_FOUND');
    return json({ cardHash: entry.cardHash, card: entry.card, agentId: entry.agentId, online: agent.online === true });
  }
}
