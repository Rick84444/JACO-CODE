import test from 'node:test';
import assert from 'node:assert/strict';
import { identifyAssistant } from '../../site/jacocode.com/assistant-apps.mjs';
import { createGrantStore } from '../../site/jacocode.com/oauth-grant-store.mjs';

const id = (c, extra = {}) => identifyAssistant({ clientId: 'abc', ...c, ...extra });

test('chat apps are recognised from the redirect host, not the display name', () => {
  assert.equal(id({ redirectUri: 'https://chatgpt.com/connector/oauth/xyz', clientName: 'Totally Claude' }).app, 'chatgpt');
  assert.equal(id({ redirectUri: 'https://claude.ai/api/mcp/auth_callback' }).label, 'Claude');
  assert.equal(id({ redirectUri: 'https://gemini.google.com/oauth/cb' }).app, 'gemini');
  assert.equal(id({ redirectUri: 'https://www.meta.ai/mcp/callback' }).app, 'muse');
  assert.equal(id({ redirectUri: 'https://evilchatgpt.com/cb', clientName: 'x' }).app, 'other');
});

test('loopback clients are told apart by name, personal tokens by kind', () => {
  assert.equal(id({ redirectUri: 'http://localhost:33418/callback', clientName: 'Claude Code (jaco)' }).app, 'claude-code');
  assert.equal(id({ redirectUri: 'http://127.0.0.1:5/cb', clientName: 'My script' }).app, 'local');
  const t = identifyAssistant({ clientId: 'personal-token', clientName: 'Gemini CLI' });
  assert.deepEqual([t.app, t.kind], ['gemini', 'token']);
  assert.equal(identifyAssistant({ clientId: 'personal-token', clientName: 'Nightly job' }).app, 'token');
});

test('the grant list carries the app, the connect time and the last use', async () => {
  const data = new Map();
  const storage = { transaction: fn => fn({ get: async k => data.get(k), put: async (k, v) => void data.set(k, v), delete: async k => void data.delete(k), list: async () => data }) };
  const store = createGrantStore(storage, { now: () => 1000 });
  const gid = 'a'.repeat(22), h = 'b'.repeat(43);
  assert.equal(await store.issue({ id: gid, codeHash: h, challenge: h, clientId: 'c1', clientName: 'ChatGPT', redirectUri: 'https://chatgpt.com/cb', scopes: ['jaco.read'] }), true);
  assert.deepEqual(await store.list(), []); // not listed until the code is redeemed
  await store.redeem({ id: gid, codeHash: h, challenge: h, clientId: 'c1', redirectUri: 'https://chatgpt.com/cb', access: 'x'.repeat(43), refresh: 'y'.repeat(43) });
  const [row] = await store.list();
  assert.equal(row.app, 'chatgpt'); assert.equal(row.label, 'ChatGPT'); assert.equal(row.createdAt, 1000);
  assert.equal(JSON.stringify(row).includes('redirectUri'), false);
});
