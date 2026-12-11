import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { AutonomyMandateStore } from '../autonomy/autonomyMandate.ts';
import { createExchangeRouter } from './exchangeRoutes.mjs';

const OPERATOR_TOKEN = 'op-' + Math.random().toString(36).slice(2);

// Same contract as server.ts requireOrganizationMutationAuth: 401 unless x-jaco-operator-token matches.
const operatorGuard = (calls) => (req, res, next) => {
  calls.push(req.body?.action);
  if (req.headers['x-jaco-operator-token'] !== OPERATOR_TOKEN) return res.status(401).json({ success: false, error: 'ORGANIZATION_OPERATOR_AUTH_REQUIRED' });
  next();
};

async function withServer(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-exchange-routes-'));
  const mandates = new AutonomyMandateStore(root);
  const guardCalls = [];
  const app = express();
  app.use(express.json());
  app.use('/api/aura/exchange', createExchangeRouter({
    client: { pendingJobs: () => [], listAgents: async () => ({ agents: [] }), hire: async () => ({ state: 'REFUSED' }) },
    mandates, requireLocalUi: (_req, _res, next) => next(), requireOperatorMutation: operatorGuard(guardCalls),
    buyerSecret: 'SKYFIRE_BUYER_KEY',
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body, headers = {}) => fetch(base + '/api/aura/exchange/budget', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base, ...headers }, body: JSON.stringify(body),
  });
  try { await fn({ mandates, post, base, guardCalls }); }
  finally { server.close(); fs.rmSync(root, { recursive: true, force: true }); }
}

test('setting the budget without the operator credential is refused and changes nothing', () => withServer(async ({ mandates, post }) => {
  let res = await post({ action: 'set', perJobUsd: 5, perDayUsd: 20, perMonthUsd: 100 });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'ORGANIZATION_OPERATOR_AUTH_REQUIRED');
  assert.equal(mandates.getExchangeBudget(), null);
  // A wrong credential, or acknowledgeQuarantine alone, does not help either.
  res = await post({ action: 'set', acknowledgeQuarantine: true }, { 'x-jaco-operator-token': 'wrong' });
  assert.equal(res.status, 401);
  assert.equal(mandates.getExchangeBudget(), null);
  // With the credential the same request sets the budget.
  res = await post({ action: 'set', perJobUsd: 5, perDayUsd: 20, perMonthUsd: 100 }, { 'x-jaco-operator-token': OPERATOR_TOKEN });
  assert.equal(res.status, 200);
  assert.equal(mandates.getExchangeBudget().perJobUsd, 5);
  // Raising an existing budget needs the credential too.
  res = await post({ action: 'set', perJobUsd: 50, perDayUsd: 200, perMonthUsd: 1000 });
  assert.equal(res.status, 401);
  assert.equal(mandates.getExchangeBudget().perJobUsd, 5);
}));

test('revoking works without the operator credential', () => withServer(async ({ mandates, post, guardCalls }) => {
  mandates.setExchangeBudget({}, 'operator');
  const res = await post({ action: 'revoke' });
  assert.equal(res.status, 200);
  assert.equal(mandates.getExchangeBudget(), null);
  assert.deepEqual(guardCalls, [], 'revoke never consults the operator credential');
}));

test('set still requires a same-origin page even with the credential', () => withServer(async ({ mandates, base }) => {
  const res = await fetch(base + '/api/aura/exchange/budget', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-jaco-operator-token': OPERATOR_TOKEN }, body: JSON.stringify({ action: 'set' }),
  });
  assert.equal(res.status, 403);
  assert.equal(mandates.getExchangeBudget(), null);
}));

test('GET budget tells the panel whether the operator credential is required', () => withServer(async ({ base }) => {
  const body = await (await fetch(base + '/api/aura/exchange/budget')).json();
  assert.equal(body.mutationAuthRequired, true);
  assert.equal(body.skyfireBuyerSecret, 'SKYFIRE_BUYER_KEY');
}));

test('server.ts guards budget set with the operator credential; the MCP gateway has no budget call', () => {
  const server = fs.readFileSync(new URL('../../../server.ts', import.meta.url), 'utf8');
  assert.match(server, /createExchangeRouter\(\{[\s\S]{0,400}requireOperatorMutation: requireOrganizationMutationAuth/);
  for (const file of ['../../../gateway/src/jaco-client.mjs', '../../../gateway/src/tool-handlers.mjs', '../../../gateway/src/tool-registry.mjs']) {
    assert.doesNotMatch(fs.readFileSync(new URL(file, import.meta.url), 'utf8'), /exchange\/budget|setExchangeBudget/, file);
  }
});
