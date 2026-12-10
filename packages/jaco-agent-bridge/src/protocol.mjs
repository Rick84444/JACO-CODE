// Shared JACO Agent Exchange protocol: card validation, card hash, pass-through fee, wire messages.
// Runs unchanged in Node and Cloudflare Workers: no node: imports, Web Crypto only.

export const EXCHANGE_PROTOCOL = 'JACO-EXCHANGE/1';

// Copied from site/jacocode.com/link-protocol.mjs (MAX_REQUEST_BYTES / MAX_RESPONSE_BYTES);
// this package must stand alone, so the values are duplicated rather than imported.
export const MAX_REQUEST_BYTES = 48 * 1024;
export const MAX_RESPONSE_BYTES = 256 * 1024;

const fail = (error) => ({ ok: false, error });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const HASH_RE = /^sha256:[0-9a-f]{64}$/;

export function canonicalJson(value) {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string': case 'boolean': return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('CANONICAL_JSON_UNSUPPORTED');
      return JSON.stringify(value);
    case 'object': break;
    default: throw new TypeError('CANONICAL_JSON_UNSUPPORTED');
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => {
      if (v === undefined) throw new TypeError('CANONICAL_JSON_UNSUPPORTED');
      return canonicalJson(v);
    }).join(',')}]`;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new TypeError('CANONICAL_JSON_UNSUPPORTED');
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export async function cardHash(card) {
  const bytes = new TextEncoder().encode(canonicalJson(card));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `sha256:${hex}`;
}

export function validateCard(card) {
  if (!isObj(card)) return fail('CARD_INVALID');
  if (!isStr(card.name, 1, 80)) return fail('CARD_NAME_INVALID');
  if (!isStr(card.description, 1, 2000)) return fail('CARD_DESCRIPTION_INVALID');
  if (!isStr(card.version, 1, 64)) return fail('CARD_VERSION_INVALID');
  if (!Array.isArray(card.skills) || card.skills.length < 1 || card.skills.length > 50) return fail('CARD_SKILLS_INVALID');
  for (const s of card.skills) {
    if (!isObj(s) || !isStr(s.id, 1, 200) || !isStr(s.name, 1, 200) || !Array.isArray(s.tags) || !s.tags.every((t) => typeof t === 'string')) {
      return fail('CARD_SKILLS_INVALID');
    }
  }
  const jaco = card.jaco;
  if (!isObj(jaco)) return fail('CARD_JACO_INVALID');
  const p = jaco.pricing;
  if (!isObj(p) || p.model !== 'fixed' || !isNum(p.amountUsd) || p.amountUsd < 0.01 || p.amountUsd > 1000) return fail('CARD_PRICE_INVALID');
  if (!Array.isArray(jaco.accepts) || jaco.accepts.length < 1 || !jaco.accepts.every((a) => a === 'skyfire')) return fail('CARD_PAYMENT_UNSUPPORTED');
  if (!isNum(jaco.latencySeconds) || jaco.latencySeconds < 1 || jaco.latencySeconds > 86400) return fail('CARD_LATENCY_INVALID');
  if (!isObj(jaco.provider) || !isStr(jaco.provider.displayName, 1, 120)) return fail('CARD_PROVIDER_INVALID');
  return { ok: true, card };
}

export function passFeeUsd(priceUsd, { percent = 10, minUsd = 0.05, maxUsd = 10 } = {}) {
  if (typeof priceUsd !== 'number' || !Number.isFinite(priceUsd) || priceUsd <= 0) throw new TypeError('PRICE_INVALID');
  const priceCents = Math.round(priceUsd * 100);
  const feeCents = Math.floor((priceCents * percent + 50) / 100); // half-up, integer cents
  const clamped = Math.min(Math.round(maxUsd * 100), Math.max(Math.round(minUsd * 100), feeCents));
  return clamped / 100;
}

const idOk = (v) => isStr(v, 1, 128);
const hashOk = (v) => typeof v === 'string' && HASH_RE.test(v);
const check = {
  provider_hello: (m) => idOk(m.agentId) && hashOk(m.cardHash),
  offer: (m) => idOk(m.offerId) && hashOk(m.cardHash) && typeof m.task === 'string' && m.task.length > 0
    && isNum(m.priceUsd) && m.priceUsd > 0 && m.priceUsd <= 1000 && isNum(m.deadline),
  offer_decision: (m) => idOk(m.offerId) && typeof m.accept === 'boolean'
    && (m.reason === undefined || typeof m.reason === 'string'),
  job_result: (m) => idOk(m.offerId) && typeof m.ok === 'boolean' && typeof m.output === 'string'
    && isObj(m.receipt) && isNum(m.receipt.startedAt) && isNum(m.receipt.finishedAt) && isNum(m.receipt.exitStatus),
  charge_permitted: (m) => idOk(m.offerId),
};
const byteLimit = { offer: MAX_REQUEST_BYTES, job_result: MAX_RESPONSE_BYTES };

export function validateMessage(msg) {
  if (!isObj(msg) || typeof msg.type !== 'string' || !Object.hasOwn(check, msg.type)) return fail('MESSAGE_TYPE_INVALID');
  const limit = byteLimit[msg.type];
  if (limit && new TextEncoder().encode(JSON.stringify(msg)).length > limit) return fail('MESSAGE_TOO_LARGE');
  if (!check[msg.type](msg)) return fail('MESSAGE_INVALID');
  return { ok: true, type: msg.type, value: msg };
}
