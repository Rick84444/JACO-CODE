import { createHash, randomUUID } from 'node:crypto';
import { verifiedSandboxGuest } from './aura-desktop-virtual-input.mjs';

export const HANDS_OFF_GUEST_PIN = Object.freeze({
  runtimeVersion: '0.24.0',
  executorVersion: '3.0',
  sourceCommit: '6a47aefa30b22aaa41a1c1ccc6ac0fc33046031a',
  entryBlob: 'a0b03d0f699c090b37832df3c7f1f7e47e35e782',
});

const operation = 'session.status';
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(value);
const denied = reason => ({ ok: false, verified: false, reason });
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const maxGrantMs = 5 * 60_000;

function requestValid(request) {
  return request && (Object.getPrototypeOf(request) === Object.prototype || Object.getPrototypeOf(request) === null) &&
    Reflect.ownKeys(request).length === 2 && Object.hasOwn(request, 'operation') && Object.hasOwn(request, 'requestId') &&
    request.operation === operation && identifier(request.requestId);
}

function activeGrant(grant, scope, now) {
  return grant?.verified === true && identifier(grant.id) &&
    grant.operatorId === scope.operatorId && grant.guestId === scope.guestId &&
    grant.operation === scope.operation && grant.requestId === scope.requestId &&
    Number.isSafeInteger(grant.issuedAt) && grant.issuedAt <= now &&
    Number.isSafeInteger(grant.expiresAt) && grant.expiresAt > now &&
    grant.expiresAt - grant.issuedAt <= maxGrantMs;
}

function readBounded(read) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('READ_TIMEOUT')); }, 5_000);
  });
  return Promise.race([Promise.resolve().then(() => read(controller.signal)), deadline]).finally(() => clearTimeout(timer));
}

/**
 * Server-local composition only. Never pass request JSON as the second argument.
 * No dispatch beyond the single native session method supplied by trusted wiring.
 */
export async function readHandsOffGuest(request, {
  enabled = false, guest, release, operatorId, resolveMandate, readSession, now = Date.now,
} = {}) {
  if (enabled !== true) return denied('DISABLED');
  if (!requestValid(request)) return denied('OPERATION_NOT_ALLOWED');
  if (!Object.entries(HANDS_OFF_GUEST_PIN).every(([key, value]) => release?.[key] === value)) {
    return denied('RELEASE_PIN_MISMATCH');
  }
  if (guest?.platform !== 'win32' || !identifier(guest.id) || !['hyperv-guest', 'virtualbox-guest'].includes(guest.mode) || !verifiedSandboxGuest(guest.wmi, guest.mode)) {
    return denied('GUEST_UNVERIFIED');
  }
  if (!identifier(operatorId) || typeof resolveMandate !== 'function' || typeof readSession !== 'function') {
    return denied('ADAPTER_UNWIRED');
  }

  const scope = Object.freeze({ operatorId, guestId: guest.id, operation, requestId: request.requestId });
  try {
    const initial = await readBounded(signal => resolveMandate(scope, signal));
    if (!activeGrant(initial, scope, now())) return denied('MANDATE_DENIED');
    const initialBinding = JSON.stringify([initial.id, initial.issuedAt, initial.expiresAt]);
    const raw = await readBounded(readSession);
    const observedMs = now();
    if (raw?.schema !== 'jaco.desktop-session/v1' || raw.ok !== true || raw.verified !== true ||
        raw.interactive !== true || raw.inputDesktop !== 'Default' ||
        !Number.isSafeInteger(raw.sessionId) || raw.sessionId <= 0 ||
        !Number.isSafeInteger(raw.foregroundHwnd) || raw.foregroundHwnd <= 0) {
      return denied('SESSION_UNVERIFIED');
    }
    const final = await readBounded(signal => resolveMandate(scope, signal));
    const verifiedMs = now();
    if (!activeGrant(final, scope, verifiedMs) ||
        JSON.stringify([final.id, final.issuedAt, final.expiresAt]) !== initialBinding) {
      return denied('MANDATE_LOST');
    }
    if (verifiedMs < observedMs || verifiedMs - observedMs > 5_000) return denied('OBSERVATION_STALE');

    const observation = { interactive: true };
    const receipt = {
      schema: 'jaco.hands-off-guest-read-receipt/v1',
      id: randomUUID(),
      observedAt: new Date(observedMs).toISOString(),
      sourceCommit: HANDS_OFF_GUEST_PIN.sourceCommit,
      runtimeVersion: HANDS_OFF_GUEST_PIN.runtimeVersion,
      operation,
      requestId: scope.requestId,
      scopeSha256: digest([scope.operatorId, scope.guestId, final.id]),
      observationSha256: digest(observation),
    };
    return { ok: true, verified: true, observation, receipt: { ...receipt, sha256: digest(receipt) } };
  } catch {
    // Bridge/authority errors can include local paths or identifiers: do not surface them.
    return denied('READ_UNAVAILABLE');
  }
}
