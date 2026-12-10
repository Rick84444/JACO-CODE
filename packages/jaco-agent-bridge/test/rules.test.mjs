import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultRules, decideOffer, ruleState } from '../src/rules.mjs';

const card = { jaco: { pricing: { model: 'fixed', amountUsd: 2.5 } } };
const offer = (over = {}) => ({ type: 'offer', offerId: 'ofr_1', cardHash: 'sha256:' + '0'.repeat(64), task: 'do it', priceUsd: 2.5, deadline: Date.now() + 60_000, ...over });
const idle = { acceptedToday: 0, active: 0 };

test('default rules are auto, 20 a day, one at a time', () => {
  assert.deepEqual(defaultRules(), { mode: 'auto', dailyLimit: 20, concurrency: 1 });
});

test('accepts an offer at the exact card price within limits', async () => {
  assert.deepEqual(await decideOffer(offer(), card, defaultRules(), idle), { accept: true, reason: 'ACCEPTED' });
});

test('price mismatch declines', async () => {
  for (const priceUsd of [2.49, 2.51, 25]) {
    assert.deepEqual(await decideOffer(offer({ priceUsd }), card, defaultRules(), idle), { accept: false, reason: 'PRICE_MISMATCH' });
  }
});

test('21st offer of the day declines', async () => {
  const d = await decideOffer(offer(), card, defaultRules(), { acceptedToday: 20, active: 0 });
  assert.deepEqual(d, { accept: false, reason: 'DAILY_LIMIT' });
  assert.equal((await decideOffer(offer(), card, defaultRules(), { acceptedToday: 19, active: 0 })).accept, true);
});

test('second concurrent offer declines', async () => {
  assert.deepEqual(await decideOffer(offer(), card, defaultRules(), { acceptedToday: 1, active: 1 }), { accept: false, reason: 'BUSY' });
});

test('manual mode asks via injected prompt', async () => {
  const rules = { ...defaultRules(), mode: 'manual' };
  const asked = [];
  const yes = await decideOffer(offer(), card, rules, idle, { prompt: async (o) => { asked.push(o.offerId); return true; } });
  assert.deepEqual(yes, { accept: true, reason: 'ACCEPTED' });
  const no = await decideOffer(offer(), card, rules, idle, { prompt: async () => false });
  assert.deepEqual(no, { accept: false, reason: 'MANUAL_DECLINED' });
  const broken = await decideOffer(offer(), card, rules, idle, { prompt: async () => { throw new Error('tty gone'); } });
  assert.deepEqual(broken, { accept: false, reason: 'MANUAL_DECLINED' });
  const none = await decideOffer(offer(), card, rules, idle);
  assert.deepEqual(none, { accept: false, reason: 'MANUAL_DECLINED' });
  assert.deepEqual(asked, ['ofr_1']);
  // The prompt is never shown for an offer the rules already decline.
  let shown = false;
  await decideOffer(offer({ priceUsd: 9 }), card, rules, idle, { prompt: async () => { shown = true; return true; } });
  assert.equal(shown, false);
});

test('ruleState counts today\'s accepted offers and active jobs', () => {
  const now = Date.UTC(2026, 11, 10, 12);
  const jobs = {
    a: { state: 'CHARGED', acceptedAt: Date.UTC(2026, 11, 10, 1) },
    b: { state: 'RUNNING', acceptedAt: Date.UTC(2026, 11, 10, 2) },
    c: { state: 'DONE', acceptedAt: Date.UTC(2026, 11, 9, 23) },
    d: { state: 'ACCEPTED', acceptedAt: Date.UTC(2026, 11, 10, 3) },
  };
  assert.deepEqual(ruleState(jobs, now), { acceptedToday: 3, active: 2 });
});
