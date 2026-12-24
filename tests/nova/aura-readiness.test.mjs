import test from 'node:test';
import assert from 'node:assert/strict';
import { novaExecutorStatus, plannerStatus, auraReadiness } from '../../runtime/src/server/connected/auraReadiness.mjs';

const json = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });
const env = { JACO_WORKPLACE_URL: 'http://127.0.0.1:1', SEER_URL: 'http://127.0.0.1:1' };
const host = state => ({ status: () => ({ state, ownership: 'runtime', restarts: 0, lastExit: null }) });

test('Nova is READY only with a live session of an executor agent', async () => {
  const agents = sessions => ({ agents: [{ requestedName: 'Nova', sessions }] });
  assert.equal((await novaExecutorStatus({ env, fetchImpl: json(200, agents([{ status: 'READY' }])) })).state, 'READY');
  assert.equal((await novaExecutorStatus({ env, fetchImpl: json(200, agents([{ status: 'BUSY' }])) })).state, 'BUSY');
  assert.deepEqual(await novaExecutorStatus({ env, fetchImpl: json(200, agents([{ status: 'OFFLINE' }])) }), { state: 'UNAVAILABLE', error: 'NOVA_NO_LIVE_SESSION', agent: 'Nova' });
  assert.equal((await novaExecutorStatus({ env, fetchImpl: json(200, { agents: [{ requestedName: 'Other', sessions: [{ status: 'READY' }] }] }) })).error, 'NOVA_NOT_REGISTERED');
  assert.equal((await novaExecutorStatus({ env, fetchImpl: json(401, {}) })).error, 'WORKPLACE_HTTP_401');
  assert.equal((await novaExecutorStatus({ env, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } })).error, 'WORKPLACE_UNREACHABLE');
});

test('Desktop AgentOS is the executor when JACO_EXECUTOR says so', async () => {
  const body = { agents: [{ requestedName: 'Nova', sessions: [{ status: 'READY' }] }] };
  assert.equal((await novaExecutorStatus({ env: { ...env, JACO_EXECUTOR: 'desktop-agentos' }, fetchImpl: json(200, body) })).error, 'NOVA_NOT_REGISTERED');
});

test('the planner comes from the runtime host when there is one, else from SEER_URL', async () => {
  assert.equal((await plannerStatus({ seerHost: host('READY') })).ownership, 'runtime');
  assert.deepEqual(await plannerStatus({ env, fetchImpl: json(200, { ok: true, service: 'seer' }) }), { state: 'READY', ownership: 'external' });
  assert.equal((await plannerStatus({ env, fetchImpl: json(200, { ok: true, service: 'other' }) })).state, 'UNAVAILABLE');
});

test('goals are ACCEPTING only when both can run; never reported as accepting otherwise', async () => {
  const nova = json(200, { agents: [{ requestedName: 'Aura', sessions: [{ status: 'READY' }] }] });
  assert.equal((await auraReadiness({ seerHost: host('READY'), env, fetchImpl: nova })).goals, 'ACCEPTING');
  assert.equal((await auraReadiness({ seerHost: host('READY'), env, fetchImpl: json(500, {}) })).goals, 'PLAN_ONLY');
  assert.equal((await auraReadiness({ seerHost: host('STARTING'), env, fetchImpl: nova })).goals, 'UNAVAILABLE');
});

test('Nova registered as a Workplace capability host is found, not reported missing', async () => {
  const body = { agents: [{ requestedName: 'ChatGPT', sessions: [{ status: 'READY' }] }],
    capabilityHosts: [{ toolId: 'nova', owner: 'aura', kind: 'tool', identity: { stable_id: 'nova' },
      sessions: [{ status: 'READY' }] }] };
  const status = await novaExecutorStatus({ env, fetchImpl: json(200, body) });
  assert.equal(status.state, 'READY'); assert.equal(status.liveSessions, 1);
  const dead = { capabilityHosts: [{ identity: { stable_id: 'jaco-nova' }, sessions: [{ status: 'OFFLINE' }] }] };
  assert.equal((await novaExecutorStatus({ env, fetchImpl: json(200, dead) })).error, 'NOVA_NO_LIVE_SESSION');
});
