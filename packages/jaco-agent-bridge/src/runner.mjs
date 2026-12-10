// Provider runner: keeps the outbound WebSocket to JACO Cloud, applies the pre-set rules to each offer, runs
// confirmed jobs on the developer's agent, returns results with receipts, and charges the customer's job token with
// the developer's own Skyfire seller key once JACO permits it (after delivery). Each offer is charged at most once.
// Unknown outcomes fail closed: a job interrupted by a restart is reported OUTCOME_UNKNOWN, never rerun, and a charge
// interrupted mid-flight is never repeated.
import WebSocket from 'ws';
import { validateCard, validateMessage, cardHash as hashCard } from './protocol.mjs';
import { chargeToken } from './skyfire.mjs';
import { createJobStore } from './state.mjs';
import { decideOffer, defaultRules, ruleState } from './rules.mjs';

export const DEFAULT_ORIGIN = 'https://jacocode.com';

// https only; plain http only on loopback (tests and local development).
export function normalizeOrigin(value = DEFAULT_ORIGIN) {
  let u;
  try { u = new URL(value); } catch { throw new Error('ORIGIN_INVALID'); }
  const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new Error('ORIGIN_INVALID');
  if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) throw new Error('ORIGIN_INVALID');
  return u.origin;
}

export function validateProviderCard(card) {
  const checked = validateCard(card);
  if (!checked.ok) return checked;
  const id = card.jaco.provider.sellerServiceId;
  if (typeof id !== 'string' || id.length < 1 || id.length > 128) return { ok: false, error: 'CARD_SELLER_MISSING' };
  return checked;
}

export function createRunner({
  origin, providerToken, agentId, card, adapter, rules = defaultRules(), home, prompt,
  log = (m) => console.log(m), loadSellerKey, fetchImpl = fetch, reconnect = {}, now = Date.now,
}) {
  const base = normalizeOrigin(origin);
  const wsUrl = base.replace(/^http/, 'ws') + '/exchange/ws?role=provider';
  const checked = validateProviderCard(card);
  if (!checked.ok) throw new Error(checked.error);
  if (!providerToken) throw new Error('PROVIDER_TOKEN_MISSING');
  const minMs = reconnect.minMs ?? 1000, maxMs = reconnect.maxMs ?? 60_000;
  const jobs = createJobStore(home);
  const tasks = new Map();        // offerId -> task text (memory only, never written to disk)
  const controllers = new Map();  // offerId -> AbortController of a running job
  const timers = new Map();       // offerId -> confirmation deadline timer
  const charging = new Set();     // offerIds with a charge in flight in this process
  let ws = null, ready = false, stopping = false, attempts = 0, retryTimer = null, deciding = 0, myHash = null;
  let finish;
  const finished = new Promise((r) => { finish = r; });

  const send = (msg) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try { ws.send(JSON.stringify(msg)); return true; } catch { return false; }
  };

  // A job accepted or running when the last process ended has an unknown outcome: report it, never rerun it.
  function recover() {
    const t = now();
    for (const [id, j] of Object.entries(jobs.all())) {
      if (j.state !== 'ACCEPTED' && j.state !== 'RUNNING') continue;
      const receipt = { startedAt: j.startedAt ?? t, finishedAt: t, exitStatus: -1 };
      jobs.update(id, { state: 'DONE', recovered: true, resultAcked: false, resultOk: false, result: { ok: false, output: 'OUTCOME_UNKNOWN', receipt } });
      log(`offer ${id}: interrupted by a restart; reporting OUTCOME_UNKNOWN (not rerun, nothing charged).`);
    }
  }

  function sendResult(id, j) {
    send({ type: 'job_result', offerId: id, ok: j.result.ok, output: j.result.output, receipt: j.result.receipt });
  }

  function resendPending() {
    for (const [id, j] of Object.entries(jobs.all())) if (j.state === 'DONE' && !j.resultAcked && j.result) sendResult(id, j);
  }

  async function onOffer(msg) {
    const id = msg.offerId;
    const existing = jobs.get(id);
    if (existing) {
      if (existing.state === 'ACCEPTED') send({ type: 'offer_decision', offerId: id, accept: true });
      return;
    }
    if (msg.cardHash !== myHash) { send({ type: 'offer_decision', offerId: id, accept: false, reason: 'CARD_VERSION_CHANGED' }); return; }
    const state = ruleState(jobs.all(), now());
    state.active += deciding; // offers waiting for a manual answer count as busy
    deciding++;
    let d;
    try { d = await decideOffer(msg, card, rules, state, { prompt }); } finally { deciding--; }
    if (d.accept) {
      // Re-check after an async prompt: another offer may have been accepted meanwhile.
      const again = ruleState(jobs.all(), now());
      if (again.active >= rules.concurrency) d = { accept: false, reason: 'BUSY' };
      else if (again.acceptedToday >= rules.dailyLimit) d = { accept: false, reason: 'DAILY_LIMIT' };
    }
    if (!d.accept) {
      send({ type: 'offer_decision', offerId: id, accept: false, reason: d.reason });
      log(`offer ${id}: declined (${d.reason}).`);
      return;
    }
    jobs.put(id, { state: 'ACCEPTED', acceptedAt: now(), priceUsd: msg.priceUsd, deadline: msg.deadline });
    tasks.set(id, msg.task);
    // Without a confirmation by the deadline the offer is closed locally and never run.
    const wait = Math.max(0, Math.min(msg.deadline - now(), 2 ** 31 - 1));
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      if (jobs.get(id)?.state === 'ACCEPTED') { jobs.update(id, { state: 'CLOSED', closedReason: 'NOT_CONFIRMED' }); tasks.delete(id); }
    }, wait));
    send({ type: 'offer_decision', offerId: id, accept: true });
    log(`offer ${id}: accepted at $${msg.priceUsd}; waiting for JACO to confirm.`);
  }

  // Records the result once (DONE) and sends it; resultOk survives after the cloud's ack drops the result body.
  function finishJob(id, result) {
    if (jobs.get(id)?.state !== 'RUNNING') return false;
    jobs.update(id, { state: 'DONE', resultAcked: false, resultOk: result.ok, result });
    sendResult(id, jobs.get(id));
    log(`offer ${id}: ${result.ok ? 'finished' : 'failed'}; result sent.`);
    return true;
  }

  async function runJob(id) {
    const task = tasks.get(id);
    const deadline = jobs.get(id).deadline;
    clearTimeout(timers.get(id)); timers.delete(id);
    const startedAt = now();
    jobs.update(id, { state: 'RUNNING', startedAt });
    const ctrl = new AbortController();
    controllers.set(id, ctrl);
    const remaining = deadline - now();
    // At the offer deadline the job is reported DEADLINE_PASSED and aborted, even if the agent ignores the abort,
    // so a hung agent never holds the concurrency slot.
    const deadlinePassed = () => {
      finishJob(id, { ok: false, output: 'DEADLINE_PASSED', receipt: { startedAt, finishedAt: now(), exitStatus: 1 } });
      ctrl.abort();
    };
    if (!(remaining > 0)) { tasks.delete(id); controllers.delete(id); deadlinePassed(); return; }
    const deadlineTimer = setTimeout(deadlinePassed, Math.min(remaining, 2 ** 31 - 1));
    log(`offer ${id}: running on the agent.`);
    let r;
    try {
      r = await adapter.run(task, { signal: ctrl.signal, timeoutMs: remaining });
    } catch (e) {
      r = { ok: false, output: `AGENT_ERROR: ${String(e?.message || e).slice(0, 500)}` };
    } finally {
      clearTimeout(deadlineTimer);
      controllers.delete(id);
      tasks.delete(id);
    }
    if (ctrl.signal.aborted || jobs.get(id)?.state !== 'RUNNING') return; // deadline, closed or stopped meanwhile
    const receipt = { startedAt, finishedAt: now(), exitStatus: r.ok ? 0 : 1 };
    let result = { ok: r.ok === true, output: typeof r.output === 'string' ? r.output : '', receipt };
    if (!validateMessage({ type: 'job_result', offerId: id, ...result }).ok) {
      result = { ok: false, output: 'OUTPUT_TOO_LARGE', receipt: { ...receipt, exitStatus: 1 } };
    }
    finishJob(id, result);
  }

  async function onPermit(msg) {
    const id = msg.offerId;
    const echo = () => send({ type: 'charge_permitted', offerId: id });
    const j = jobs.get(id);
    if (charging.has(id)) return; // the in-flight charge echoes when it is recorded
    if (!j) {
      jobs.put(id, { state: 'CHARGE_FAILED', chargeError: 'OFFER_UNKNOWN_LOCALLY' });
      log(`offer ${id}: JACO permitted a charge for an offer this bridge has no record of; not charged.`);
      return echo();
    }
    if (j.state === 'CHARGED' || j.state === 'CHARGE_FAILED' || j.state === 'CHARGE_REFUSED') return echo();
    if (j.state === 'CHARGING') {
      // A charge was in flight when the last process ended: its outcome is unknown, so it is never repeated.
      jobs.update(id, { state: 'CHARGE_FAILED', chargeError: 'CHARGE_OUTCOME_UNKNOWN' });
      log(`offer ${id}: the earlier charge attempt has an unknown outcome; not retried. Check your Skyfire dashboard.`);
      return echo();
    }
    if (j.state !== 'DONE') {
      jobs.update(id, { state: 'CHARGE_FAILED', chargeError: `OFFER_NOT_DELIVERED_LOCALLY:${j.state}` });
      log(`offer ${id}: charge permit for an offer in state ${j.state}; not charged.`);
      return echo();
    }
    // Defense in depth: never charge for a job recovered after a restart or one whose result reported failure,
    // even when JACO permits it.
    const resultOk = j.resultOk ?? j.result?.ok;
    if (j.recovered || resultOk !== true) {
      jobs.update(id, { state: 'CHARGE_REFUSED', chargeError: j.recovered ? 'RECOVERED_AFTER_RESTART' : 'RESULT_NOT_OK' });
      log(`offer ${id}: JACO permitted a charge, but this job ${j.recovered ? 'was interrupted by a restart' : 'did not succeed'}; not charged.`);
      return echo();
    }
    // Never charge more than the price accepted for this offer.
    const permitPrice = Number.isFinite(msg.priceUsd) && msg.priceUsd > 0 ? msg.priceUsd : j.priceUsd;
    const amount = Math.min(j.priceUsd, permitPrice);
    charging.add(id);
    jobs.update(id, { state: 'CHARGING', chargeStartedAt: now() });
    let outcome;
    try {
      const apiKey = await loadSellerKey();
      const r = await chargeToken(msg.jobToken, amount, { apiKey, fetchImpl });
      outcome = r.ok
        ? { state: 'CHARGED', chargedAt: now(), amountUsd: amount, amountCharged: r.amountCharged ?? null }
        : { state: 'CHARGE_FAILED', chargeError: String(r.error || 'CHARGE_REFUSED') + (r.status ? ` (HTTP ${r.status})` : '') };
    } catch (e) {
      outcome = { state: 'CHARGE_FAILED', chargeError: `CHARGE_OUTCOME_UNKNOWN: ${String(e?.message || e).slice(0, 200)}` };
    }
    jobs.update(id, outcome); // recorded before the echo: a resent permit then finds CHARGED / CHARGE_FAILED
    charging.delete(id);
    if (outcome.state === 'CHARGED') log(`offer ${id}: charged $${amount} to the customer's job token.`);
    else log(`offer ${id}: charge failed (${outcome.chargeError}). JACO sends the job token only once, so it is not retried; use the JACO receipt to settle with the customer.`);
    echo();
  }

  function onMessage(raw) {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    const id = msg.offerId;
    switch (msg.type) {
      case 'provider_ready':
        ready = true; attempts = 0;
        log(`connected to JACO as ${agentId}; card ${myHash.slice(0, 19)}… is live.`);
        resendPending();
        return;
      case 'offer':
        if (!validateMessage(msg).ok) return;
        onOffer(msg).catch((e) => log(`offer ${id}: ${e.message}`));
        return;
      case 'offer_confirmed': {
        const j = jobs.get(id);
        if (j?.state === 'ACCEPTED' && tasks.has(id)) runJob(id).catch((e) => log(`offer ${id}: ${e.message}`));
        return;
      }
      case 'offer_closed': {
        const j = jobs.get(id);
        if (j?.state === 'ACCEPTED' || j?.state === 'RUNNING') {
          clearTimeout(timers.get(id)); timers.delete(id);
          jobs.update(id, { state: 'CLOSED', closedReason: String(msg.state || 'CLOSED') });
          controllers.get(id)?.abort();
          tasks.delete(id);
          log(`offer ${id}: closed by JACO (${msg.state}).`);
        }
        return;
      }
      case 'result_ack':
        if (jobs.get(id)?.state === 'DONE') jobs.update(id, { resultAcked: true, result: undefined, resultHash: msg.resultHash, cloudState: msg.state });
        return;
      case 'result_rejected':
        if (jobs.get(id)?.state === 'DONE') {
          jobs.update(id, { resultAcked: true, result: undefined, rejected: String(msg.error || 'REJECTED') });
          log(`offer ${id}: result rejected by JACO (${msg.error}).`);
        }
        return;
      case 'charge_permitted':
        if (typeof id !== 'string' || typeof msg.jobToken !== 'string') return;
        onPermit(msg).catch((e) => log(`offer ${id}: ${e.message}`));
        return;
      case 'error':
        log(`JACO reported an error${id ? ` for offer ${id}` : ''}: ${msg.error}`);
        return;
      default:
    }
  }

  function end(reason) {
    if (stopping) return;
    stopping = true;
    clearTimeout(retryTimer);
    for (const t of timers.values()) clearTimeout(t);
    for (const c of controllers.values()) c.abort();
    try { ws?.close(1000); } catch { /* already closed */ }
    finish(reason);
  }

  function scheduleReconnect() {
    if (stopping) return;
    const delay = Math.min(maxMs, minMs * 2 ** attempts) * (0.5 + Math.random() / 2);
    attempts++;
    log(`connection lost; reconnecting in ${Math.round(delay / 1000)} s.`);
    retryTimer = setTimeout(connect, delay);
  }

  function connect() {
    if (stopping) return;
    ready = false;
    const sock = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${providerToken}` }, handshakeTimeout: 15_000 });
    ws = sock;
    sock.on('open', () => send({ type: 'provider_hello', agentId, cardHash: myHash, card }));
    sock.on('message', onMessage);
    sock.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        let error = `HTTP_${res.statusCode}`;
        try { error = JSON.parse(body).error || error; } catch { /* not JSON */ }
        if (res.statusCode === 401 || res.statusCode === 403) {
          log(`JACO refused the connection (${error}). Run \`jaco-agent login\` again if your pairing expired.`);
          end(`UNAUTHORIZED:${error}`);
        } else {
          sock.terminate();
        }
      });
    });
    sock.on('error', () => { /* 'close' follows and decides */ });
    sock.on('close', (code) => {
      if (ws !== sock) return;
      ready = false;
      if (stopping) return;
      if (code === 4003) { log('JACO closed the connection: this agent was revoked or its pairing expired. Run `jaco-agent login`.'); end('REVOKED_OR_EXPIRED'); return; }
      if (code === 4001) { log('another jaco-agent bridge connected for this agent; this one stops.'); end('REPLACED'); return; }
      scheduleReconnect();
    });
  }

  return {
    start() {
      (async () => {
        myHash = await hashCard(card);
        recover();
        connect();
      })().catch((e) => { log(`bridge failed to start: ${e.message}`); end(`START_FAILED:${e.message}`); });
      return finished;
    },
    async stop() {
      const sock = ws;
      end('STOPPED');
      if (sock && sock.readyState !== WebSocket.CLOSED) await new Promise((r) => { sock.once('close', r); setTimeout(r, 1000); });
      return finished;
    },
    get ready() { return ready; },
  };
}
