import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AutonomyMandateStore } from '../../runtime/src/server/autonomy/autonomyMandate.ts';

const fixture = fn => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-exchange-budget-'));
  try { return fn(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
};

const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);
const DAY = 86_400_000;

test('no budget set refuses every spend', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  assert.equal(store.getExchangeBudget(), null);
  assert.deepEqual(store.evaluateExchangeSpend(1, T0), { allowed: false, reason: 'EXCHANGE_BUDGET_NOT_SET' });
  assert.deepEqual(store.recordExchangeSpend('offer-1', 1, T0), { recorded: false, reason: 'EXCHANGE_BUDGET_NOT_SET' });
}));

test('setExchangeBudget applies defaults and records the confirming actor', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  const budget = store.setExchangeBudget({}, 'operator');
  assert.equal(budget.perJobUsd, 5);
  assert.equal(budget.perDayUsd, 20);
  assert.equal(budget.perMonthUsd, 100);
  assert.equal(budget.confirmedBy, 'operator');
  assert.ok(Number.isFinite(Date.parse(budget.confirmedAt)));
  assert.deepEqual(store.evaluateExchangeSpend(5, T0), { allowed: true, reason: 'OK' });
}));

test('invalid budgets and missing actor are rejected', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  const bad = [
    { perJobUsd: 0 }, { perJobUsd: -1 }, { perJobUsd: Number.NaN }, { perJobUsd: Infinity },
    { perJobUsd: 30, perDayUsd: 20 }, { perDayUsd: 200, perMonthUsd: 100 },
    { perJobUsd: 5, perDayUsd: 20, perMonthUsd: 10001 }, { perJobUsd: '5' },
  ];
  for (const input of bad) assert.throws(() => store.setExchangeBudget(input, 'operator'), /EXCHANGE_BUDGET_INVALID/, JSON.stringify(input));
  for (const actor of ['', '   ', undefined, null, 42]) assert.throws(() => store.setExchangeBudget({}, actor), /EXCHANGE_BUDGET_INVALID/);
  assert.equal(store.getExchangeBudget(), null);
}));

test('amount must be finite and positive', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  for (const amount of [0, -1, Number.NaN, Infinity, '1']) {
    assert.deepEqual(store.evaluateExchangeSpend(amount, T0), { allowed: false, reason: 'EXCHANGE_AMOUNT_INVALID' });
    assert.equal(store.recordExchangeSpend('x', amount, T0).recorded, false);
  }
}));

test('5.01 over the per-job cap is refused', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({ perJobUsd: 5, perDayUsd: 20, perMonthUsd: 100 }, 'operator');
  assert.deepEqual(store.evaluateExchangeSpend(5.01, T0), { allowed: false, reason: 'EXCHANGE_BUDGET_EXCEEDED' });
  assert.deepEqual(store.evaluateExchangeSpend(5, T0), { allowed: true, reason: 'OK' });
}));

test('day total 20 then 0.01 is refused; float drift does not matter', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  // 0.1 * 200 accumulates float drift; cents comparison must still allow exactly 20.00.
  for (let i = 0; i < 4; i++) assert.deepEqual(store.recordExchangeSpend(`a-${i}`, 4.9, T0), { recorded: true });
  assert.deepEqual(store.recordExchangeSpend('a-4', 0.4, T0), { recorded: true });
  assert.deepEqual(store.evaluateExchangeSpend(0.01, T0), { allowed: false, reason: 'EXCHANGE_BUDGET_EXCEEDED' });
  assert.deepEqual(store.recordExchangeSpend('a-5', 0.01, T0), { recorded: false, reason: 'EXCHANGE_BUDGET_EXCEEDED' });
}));

test('month total 100 is refused even across days', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  const monthStart = Date.UTC(2026, 11, 1, 10, 0, 0);
  for (let d = 0; d < 5; d++) {
    for (let j = 0; j < 4; j++) assert.deepEqual(store.recordExchangeSpend(`m-${d}-${j}`, 5, monthStart + d * DAY), { recorded: true });
  }
  assert.deepEqual(store.evaluateExchangeSpend(0.01, monthStart + 6 * DAY), { allowed: false, reason: 'EXCHANGE_BUDGET_EXCEEDED' });
  // New UTC month resets.
  assert.deepEqual(store.evaluateExchangeSpend(5, Date.UTC(2027, 0, 1, 0, 0, 0)), { allowed: true, reason: 'OK' });
}));

test('budget windows reset at UTC day boundaries', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  const lastSecond = Date.UTC(2026, 11, 10, 23, 59, 59);
  for (let j = 0; j < 4; j++) store.recordExchangeSpend(`d-${j}`, 5, lastSecond);
  assert.equal(store.evaluateExchangeSpend(1, lastSecond).allowed, false);
  assert.deepEqual(store.evaluateExchangeSpend(1, Date.UTC(2026, 11, 11, 0, 0, 0)), { allowed: true, reason: 'OK' });
}));

test('same offerId recorded twice counts once', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  assert.deepEqual(store.recordExchangeSpend('offer-1', 5, T0), { recorded: true });
  assert.deepEqual(store.recordExchangeSpend('offer-1', 5, T0), { recorded: false, reason: 'ALREADY_RECORDED' });
  for (let j = 2; j <= 4; j++) assert.deepEqual(store.recordExchangeSpend(`offer-${j}`, 5, T0), { recorded: true });
  // 4 distinct offers = 20; a double count would have refused offer-4.
  assert.equal(store.evaluateExchangeSpend(0.01, T0).allowed, false);
  assert.throws(() => store.recordExchangeSpend('', 1, T0), /EXCHANGE_OFFER_ID_INVALID/);
}));

test('budget and spend survive a store reload from disk; mandates file stays an array', () => fixture(root => {
  let store = new AutonomyMandateStore(root);
  store.setExchangeBudget({ perJobUsd: 3, perDayUsd: 6, perMonthUsd: 50 }, 'operator');
  store.recordExchangeSpend('offer-1', 3, T0);
  store = new AutonomyMandateStore(root);
  assert.equal(store.getExchangeBudget().perJobUsd, 3);
  assert.deepEqual(store.recordExchangeSpend('offer-1', 3, T0), { recorded: false, reason: 'ALREADY_RECORDED' });
  assert.deepEqual(store.recordExchangeSpend('offer-2', 3, T0), { recorded: true });
  assert.equal(store.evaluateExchangeSpend(0.01, T0).allowed, false);
  const mandates = JSON.parse(fs.readFileSync(path.join(root, '.jaco', 'state', 'autonomy', 'mandates.json'), 'utf8'));
  assert.ok(Array.isArray(mandates), 'existing readers (standing-tool-authority, emergency-stop) require an array');
}));

test('spend entries older than 400 days are pruned on write', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  store.recordExchangeSpend('old', 1, T0);
  store.recordExchangeSpend('new', 1, T0 + 401 * DAY);
  const file = path.join(root, '.jaco', 'state', 'autonomy', 'exchange-budget.json');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(state.exchangeSpend.map(e => e.offerId), ['new']);
}));

test('revokeExchangeBudget refuses further spend', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  store.revokeExchangeBudget('operator');
  assert.equal(store.getExchangeBudget(), null);
  assert.deepEqual(store.evaluateExchangeSpend(1, T0), { allowed: false, reason: 'EXCHANGE_BUDGET_NOT_SET' });
  assert.throws(() => store.revokeExchangeBudget(''), /EXCHANGE_BUDGET_INVALID/);
}));

test('corrupt exchange state fails closed', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  fs.writeFileSync(path.join(root, '.jaco', 'state', 'autonomy', 'exchange-budget.json'), '{not json');
  assert.deepEqual(store.evaluateExchangeSpend(1, T0), { allowed: false, reason: 'EXCHANGE_BUDGET_NOT_SET' });
  assert.throws(() => store.recordExchangeSpend('x', 1, T0), /EXCHANGE_STATE_INVALID/);
}));

test('FINANCIAL consequence stays REVIEW with a budget set, and FINANCIAL=ALLOW still throws', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  const signed = store.sign(store.create({ name: 'Exchange', mission: 'Use the agent exchange within budget.' }).id);
  assert.equal(store.evaluate(signed.id, 'FINANCIAL', true).decision, 'REVIEW');
  store.setExchangeBudget({}, 'operator');
  const withBudget = store.evaluate(signed.id, 'FINANCIAL', true);
  assert.equal(withBudget.decision, 'REVIEW');
  assert.equal(withBudget.allowed, false);
  assert.throws(() => store.updateOperator(signed.id, { decisions: { FINANCIAL: 'ALLOW' } }, signed.revision), /MANDATE_FINANCIAL_REVIEW_REQUIRED/);
  const created = store.sign(store.create({ name: 'Try allow', mission: 'Attempt to allow money.', decisions: { FINANCIAL: 'ALLOW' } }).id);
  assert.equal(store.evaluate(created.id, 'FINANCIAL', true).decision, 'REVIEW');
  const denied = store.updateOperator(signed.id, { decisions: { FINANCIAL: 'DENY' } }, signed.revision);
  assert.equal(store.evaluate(denied.id, 'FINANCIAL', true).decision, 'DENY');
}));

const exchangeFile = root => path.join(root, '.jaco', 'state', 'autonomy', 'exchange-budget.json');

test('corrupt state: revoke quarantines the file, keeps the copy, and set is refused until acknowledged', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  for (let j = 0; j < 4; j++) store.recordExchangeSpend(`q-${j}`, 5, T0);
  const corrupt = '{not json';
  fs.writeFileSync(exchangeFile(root), corrupt);
  assert.throws(() => store.setExchangeBudget({}, 'operator'), /EXCHANGE_STATE_INVALID/);
  store.revokeExchangeBudget('operator');
  const dir = path.dirname(exchangeFile(root));
  const copies = fs.readdirSync(dir).filter(name => name.startsWith('exchange-budget.json.corrupt-'));
  assert.equal(copies.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, copies[0]), 'utf8'), corrupt, 'corrupt copy kept on disk');
  const state = JSON.parse(fs.readFileSync(exchangeFile(root), 'utf8'));
  assert.deepEqual(state, { exchangeBudget: null, exchangeSpend: [], quarantinedFrom: copies[0] });
  // Fail closed while quarantined.
  assert.deepEqual(store.evaluateExchangeSpend(1, T0), { allowed: false, reason: 'EXCHANGE_BUDGET_NOT_SET' });
  assert.deepEqual(store.recordExchangeSpend('q-x', 1, T0), { recorded: false, reason: 'EXCHANGE_BUDGET_NOT_SET' });
  // A plain re-set cannot erase the lost history.
  assert.throws(() => store.setExchangeBudget({}, 'operator'), /EXCHANGE_STATE_QUARANTINED/);
  store.revokeExchangeBudget('operator');
  assert.throws(() => store.setExchangeBudget({}, 'operator'), /EXCHANGE_STATE_QUARANTINED/, 'second revoke keeps the marker');
  const acknowledged = store.setExchangeBudget({ acknowledgeQuarantine: true }, 'operator');
  assert.equal(acknowledged.perJobUsd, 5);
  assert.equal(JSON.parse(fs.readFileSync(exchangeFile(root), 'utf8')).quarantinedFrom, undefined, 'marker cleared');
  assert.deepEqual(store.evaluateExchangeSpend(5, T0), { allowed: true, reason: 'OK' });
  assert.ok(fs.existsSync(path.join(dir, copies[0])));
}));

test('valid JSON with the wrong shape is treated as invalid state (fail closed)', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({}, 'operator');
  const okBudget = { perJobUsd: 5, perDayUsd: 20, perMonthUsd: 100, confirmedAt: '2026-12-10T00:00:00.000Z', confirmedBy: 'operator' };
  const okEntry = { offerId: 'a', amountCents: 100, at: '2026-12-10T12:00:00.000Z' };
  const bad = [
    [], null, 42,
    { exchangeBudget: okBudget },
    { exchangeBudget: { ...okBudget, perJobUsd: 50 }, exchangeSpend: [] },
    { exchangeBudget: { ...okBudget, perMonthUsd: 20000 }, exchangeSpend: [] },
    { exchangeBudget: { ...okBudget, perDayUsd: 'Infinity' }, exchangeSpend: [] },
    { exchangeBudget: { ...okBudget, confirmedBy: '' }, exchangeSpend: [] },
    { exchangeBudget: okBudget, exchangeSpend: [{ ...okEntry, at: '2026-12-10' }] },
    { exchangeBudget: okBudget, exchangeSpend: [{ ...okEntry, at: '2026-12-10T12:00:00Z' }] },
    { exchangeBudget: okBudget, exchangeSpend: [{ ...okEntry, amountCents: 1.5 }] },
    { exchangeBudget: okBudget, exchangeSpend: [], quarantinedFrom: 7 },
  ];
  for (const value of bad) {
    fs.writeFileSync(exchangeFile(root), JSON.stringify(value));
    assert.equal(store.getExchangeBudget(), null, JSON.stringify(value));
    assert.deepEqual(store.evaluateExchangeSpend(1, T0), { allowed: false, reason: 'EXCHANGE_BUDGET_NOT_SET' }, JSON.stringify(value));
    assert.throws(() => store.recordExchangeSpend('z', 1, T0), /EXCHANGE_STATE_INVALID/, JSON.stringify(value));
  }
  fs.writeFileSync(exchangeFile(root), JSON.stringify({ exchangeBudget: okBudget, exchangeSpend: [okEntry] }));
  assert.deepEqual(store.evaluateExchangeSpend(1, T0), { allowed: true, reason: 'OK' }, 'control: well-formed state is accepted');
}));

test('reserved amounts of unresolved jobs count against the day and month caps, not the per-job cap', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  store.setExchangeBudget({ perJobUsd: 5, perDayUsd: 20, perMonthUsd: 100 }, 'operator');
  assert.deepEqual(store.evaluateExchangeSpend(5, T0, 15), { allowed: true, reason: 'OK' });
  assert.deepEqual(store.evaluateExchangeSpend(5, T0, 15.01), { allowed: false, reason: 'EXCHANGE_BUDGET_EXCEEDED' });
  assert.deepEqual(store.evaluateExchangeSpend(5.01, T0, 0), { allowed: false, reason: 'EXCHANGE_BUDGET_EXCEEDED' });
  store.recordExchangeSpend('offer-r1', 4, T0);
  assert.deepEqual(store.evaluateExchangeSpend(1, T0, 15), { allowed: true, reason: 'OK' });
  assert.deepEqual(store.evaluateExchangeSpend(1, T0, 15.01), { allowed: false, reason: 'EXCHANGE_BUDGET_EXCEEDED' });
  for (const bad of [-1, Number.NaN, Infinity, '2']) {
    assert.deepEqual(store.evaluateExchangeSpend(1, T0, bad), { allowed: false, reason: 'EXCHANGE_AMOUNT_INVALID' });
  }
}));

test('exchangeStatus reports the budget, readability and the quarantined copy', () => fixture(root => {
  const store = new AutonomyMandateStore(root);
  assert.deepEqual(store.exchangeStatus(), { budget: null, stateValid: true, quarantinedFrom: null });
  store.setExchangeBudget({}, 'operator');
  assert.equal(store.exchangeStatus().budget.perJobUsd, 5);
  const file = path.join(root, '.jaco', 'state', 'autonomy', 'exchange-budget.json');
  fs.writeFileSync(file, '{broken');
  assert.deepEqual(store.exchangeStatus(), { budget: null, stateValid: false, quarantinedFrom: null });
  store.revokeExchangeBudget('operator');
  const status = store.exchangeStatus();
  assert.equal(status.stateValid, true);
  assert.match(status.quarantinedFrom, /^exchange-budget\.json\.corrupt-/);
}));
