import test from 'node:test';
import assert from 'node:assert/strict';
import { assessReadiness, versionCompare } from '../../site/jacocode.com/public/link/readiness.mjs';
import { sanitizeHealth } from '../../site/jacocode.com/computer-health.mjs';

const now = Date.parse('2026-12-17T15:40:00Z');
const report = (over = {}) => ({ online: true, stale: false, label: 'DicksDator', health: {
  computer: { jaco: '0.25.5' }, memory: { usedPct: 93.3 }, disk: { usedPct: 98.4, freeGb: 7.4 }, ...over } });
const chat = (clientName, scopes, extra = {}) => ({ clientName, scopes, lastUsedAt: now / 1000 - 3600, quotaExempt: true, ...extra });
const ALL = ['jaco.read', 'jaco.tools', 'jaco.write', 'jaco.goal', 'jaco.memory'];
const byId = r => Object.fromEntries(r.checks.map(c => [c.id, c]));

test('DicksDator this afternoon: memory, disk and version are named as needed with the exact step', () => {
  const r = assessReadiness({ computers: [report(), { online: false, label: 'Windows PC', health: null }],
    assistants: [chat('Claude', ALL), chat('Meta Muse', ['jaco.read', 'jaco.tools', 'jaco.memory'])], latestVersion: '0.25.6', ownerQuota: true, now });
  const c = byId(r);
  assert.equal(c.computer.state, 'ready');
  assert.equal(c.version.state, 'needed'); assert.deepEqual(c.version.items, ['DicksDator runs 0.25.5']); assert.match(c.version.need, /0\.25\.6/);
  assert.equal(c.memory.state, 'needed'); assert.deepEqual(c.memory.items, ['DicksDator 93% used']);
  assert.equal(c.disk.state, 'needed'); assert.deepEqual(c.disk.items, ['DicksDator 7.4 GB free']);
  assert.equal(c.chat.state, 'ready');
  assert.equal(c.permissions.state, 'needed'); assert.match(c.permissions.items[0], /^Meta Muse: cannot change files.*give Aura goals$/);
  assert.equal(r.next.id, 'version', 'the first needed step is offered first');
  assert.equal(r.ready, r.checks.filter(x => x.state === 'ready').length);
});

test('unknown is never counted as ready, and an old computer is not called up to date', () => {
  const r = assessReadiness({ computers: [report({ computer: {} })], assistants: [], latestVersion: '0.25.6', now });
  assert.equal(byId(r).version.state, 'unknown');
  assert.ok(!r.checks.some(c => c.state === 'ready' && c.id === 'version'));
  assert.equal(r.unknown, 1);
  const none = assessReadiness({ computers: null, assistants: null, now });
  assert.equal(none.ready, 0); assert.ok(none.checks.every(c => c.state === 'unknown'));
});

test('owner chats connected before the owner quota are named; others are not asked', () => {
  const chats = [chat('Claude', ALL, { quotaExempt: false }), chat('ChatGPT', ALL)];
  assert.deepEqual(byId(assessReadiness({ computers: [], assistants: chats, ownerQuota: true, now })).quota.items, ['Claude']);
  assert.equal(byId(assessReadiness({ computers: [], assistants: chats, ownerQuota: false, now })).quota, undefined);
});

test('a chat without the working permissions is not counted as able to work', () => {
  const r = byId(assessReadiness({ computers: [], assistants: [chat('Gemini CLI', ['jaco.read'])], now }));
  assert.equal(r.chat.state, 'needed'); assert.match(r.chat.need, /read through shared tools and files, read and write the shared memory/);
});

test('a forgotten chat is flagged after 14 days', () => {
  const r = byId(assessReadiness({ computers: [], assistants: [chat('ChatGPT', ALL, { lastUsedAt: now / 1000 - 20 * 86400 })], now }));
  assert.deepEqual(r.idle.items, ['ChatGPT']);
});

test('version comparison and the health report carry the JACO version, nothing else', () => {
  assert.equal(versionCompare('0.25.5', '0.25.6'), -1); assert.equal(versionCompare('0.26.0', '0.25.9'), 1); assert.equal(versionCompare('x', '0.25.6'), null);
  const base = { schema: 'jaco.computer-health/v1', collectedAt: new Date(now).toISOString(), computer: { name: 'DicksDator', jaco: '0.25.5' } };
  assert.equal(sanitizeHealth(base).computer.jaco, '0.25.5');
  assert.equal(sanitizeHealth({ ...base, computer: { jaco: '0.25.5; rm -rf' } }).computer.jaco, '');
});
