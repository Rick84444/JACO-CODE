import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXCHANGE_PROTOCOL, canonicalJson, cardHash, validateCard, passFeeUsd, validateMessage,
} from '../src/protocol.mjs';

function sampleCard() {
  return {
    name: 'Refactor Bot',
    description: 'Refactors JavaScript modules.',
    version: '1.0.0',
    skills: [{ id: 'refactor', name: 'Refactor', tags: ['js'] }],
    jaco: {
      pricing: { model: 'fixed', amountUsd: 2 },
      accepts: ['skyfire'],
      latencySeconds: 600,
      provider: { displayName: 'Example Dev' },
    },
  };
}
const withJaco = (patch) => ({ ...sampleCard(), jaco: { ...sampleCard().jaco, ...patch } });
const hash = 'sha256:' + 'a'.repeat(64);
const offer = (over = {}) => ({ type: 'offer', offerId: 'o_12345678', cardHash: hash, task: 'do it', priceUsd: 1, deadline: Date.now() + 6e4, ...over });

test('protocol constant', () => assert.equal(EXCHANGE_PROTOCOL, 'JACO-EXCHANGE/1'));

test('canonicalJson sorts keys without whitespace', () => {
  assert.equal(canonicalJson({ b: [1, { d: 1, c: 2 }], a: 'x' }), '{"a":"x","b":[1,{"c":2,"d":1}]}');
});

test('fee rule', () => {
  assert.equal(passFeeUsd(0.5), 0.05); assert.equal(passFeeUsd(0.1), 0.05);
  assert.equal(passFeeUsd(2), 0.2); assert.equal(passFeeUsd(2.37), 0.24);
  assert.equal(passFeeUsd(200), 10); assert.equal(passFeeUsd(20, { percent: 5 }), 1);
});

test('card hash is order independent and well formed', async () => {
  assert.equal(await cardHash({ a: 1, b: { c: 2, d: 3 } }), await cardHash({ b: { d: 3, c: 2 }, a: 1 }));
  assert.match(await cardHash({ a: 1 }), /^sha256:[0-9a-f]{64}$/);
  assert.notEqual(await cardHash({ a: 1 }), await cardHash({ a: 2 }));
});

test('card validation', () => {
  assert.equal(validateCard(sampleCard()).ok, true);
  assert.equal(validateCard(withJaco({ pricing: { model: 'fixed', amountUsd: 0 } })).error, 'CARD_PRICE_INVALID');
  assert.equal(validateCard(withJaco({ pricing: { model: 'fixed', amountUsd: 1001 } })).error, 'CARD_PRICE_INVALID');
  assert.equal(validateCard(withJaco({ accepts: ['card'] })).error, 'CARD_PAYMENT_UNSUPPORTED');
  assert.equal(validateCard(withJaco({ accepts: [] })).error, 'CARD_PAYMENT_UNSUPPORTED');
  assert.equal(validateCard(withJaco({ latencySeconds: 0 })).error, 'CARD_LATENCY_INVALID');
  assert.equal(validateCard(withJaco({ provider: {} })).error, 'CARD_PROVIDER_INVALID');
  assert.equal(validateCard({ ...sampleCard(), name: '' }).error, 'CARD_NAME_INVALID');
  assert.equal(validateCard({ ...sampleCard(), skills: [] }).error, 'CARD_SKILLS_INVALID');
  assert.equal(validateCard(null).error, 'CARD_INVALID');
  const kept = validateCard({ ...sampleCard(), capabilities: { streaming: false } });
  assert.deepEqual(kept.card.capabilities, { streaming: false });
});

test('message validation accepts each type', () => {
  assert.equal(validateMessage({ type: 'provider_hello', agentId: 'agent_1', cardHash: hash }).type, 'provider_hello');
  assert.equal(validateMessage(offer()).ok, true);
  assert.equal(validateMessage({ type: 'offer_decision', offerId: 'o_12345678', accept: false, reason: 'busy' }).ok, true);
  assert.equal(validateMessage({ type: 'job_result', offerId: 'o_12345678', ok: true, output: 'done', receipt: { startedAt: 1, finishedAt: 2, exitStatus: 0 } }).ok, true);
  assert.equal(validateMessage({ type: 'charge_permitted', offerId: 'o_12345678' }).ok, true);
});

test('message validation rejects bad input', () => {
  assert.equal(validateMessage({ type: 'nope' }).ok, false);
  assert.equal(validateMessage(offer({ priceUsd: -1 })).ok, false);
  assert.equal(validateMessage(offer({ cardHash: 'bad' })).ok, false);
  assert.equal(validateMessage({ type: 'offer_decision', offerId: 'o_12345678', accept: 'yes' }).ok, false);
});

test('oversized task rejected', () => assert.equal(validateMessage(offer({ task: 'x'.repeat(49 * 1024) })).error, 'MESSAGE_TOO_LARGE'));

test('oversized job result rejected', () => assert.equal(validateMessage({ type: 'job_result', offerId: 'o_12345678', ok: true, output: 'x'.repeat(257 * 1024), receipt: { startedAt: 1, finishedAt: 2, exitStatus: 0 } }).error, 'MESSAGE_TOO_LARGE'));
