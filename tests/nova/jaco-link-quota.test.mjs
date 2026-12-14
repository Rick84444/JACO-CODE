// Quota per Google account instead of a time limit: a paired computer is not logged out, the account gets 10 000
// free calls, and the call after that is refused with an explicit message before anything reaches the computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JacoLinkRoom } from '../../site/jacocode.com/link.mjs';

const did = 'abcdefghijklmnopqr';
class Store {
  constructor() { this.data = new Map(); }
  get(key) { return Promise.resolve(this.data.get(key)); }
  put(key, value) { this.data.set(key, value); return Promise.resolve(); }
  delete(key) { this.data.delete(key); return Promise.resolve(); }
  list({ prefix } = {}) { return Promise.resolve(new Map([...this.data].filter(([k]) => k.startsWith(prefix || '')))); }
}
class Socket {
  constructor(role, deviceId = null) { this.attachment = { role, deviceId, sessionId: role + '-session', pending: [] }; this.sent = []; }
  deserializeAttachment() { return this.attachment; }
  serializeAttachment(value) { this.attachment = structuredClone(value); }
  send(value) { this.sent.push(JSON.parse(value)); }
  close() {}
}
function setup(env) {
  const storage = new Store(), sockets = [new Socket('host', did), new Socket('phone')];
  const ctx = { storage, getWebSockets: () => sockets };
  return { room: Object.assign(new JacoLinkRoom(ctx, env), { ctx }), host: sockets[0], phone: sockets[1], storage };
}
let seq = 0;
const call = () => JSON.stringify({ type: 'rpc', id: `123e4567-e89b-42d3-a456-${String(++seq).padStart(12, '0')}`, method: 'GET', path: '/api/aura/plan' });
const settle = async phone => { await new Promise(r => setImmediate(r)); return phone.sent.at(-1); };

test('free quota is 10 000 calls per account and the default is not time based', async () => {
  const { room } = setup({});
  await room.ready;
  const usage = await (await room.fetch(new Request('https://internal/usage'))).json();
  assert.equal(usage.used, 0);
  assert.equal(usage.limit, 10000);
  assert.equal(usage.plan, 'free');
  assert.equal(usage.allowed, true);
});

test('calls up to the limit reach the computer, the next is refused with a message and the computer stays connected', async () => {
  const { room, host, phone, storage } = setup({ LINK_FREE_CALLS: '3' });
  for (let i = 0; i < 3; i++) {
    room.webSocketMessage(phone, call());
    await settle(phone);
    phone.attachment.pending = []; // the computer's answer is not part of this test
  }
  assert.equal(host.sent.filter(m => m.type === 'rpc').length, 3);
  assert.equal((await storage.get('usage')).used, 3);
  room.webSocketMessage(phone, call());
  const refusal = await settle(phone);
  assert.equal(refusal.type, 'rpc_result');
  assert.equal(refusal.status, 402);
  assert.equal(refusal.body.error, 'QUOTA_EXCEEDED');
  assert.match(refusal.body.message, /179 kr \(VAT included\) gives unlimited calls for 30 days on up to 3 computers/);
  assert.match(refusal.body.message, /stays connected/);
  assert.equal(host.sent.filter(m => m.type === 'rpc').length, 3, 'nothing reached the computer');
  assert.equal((await storage.get('usage')).used, 3, 'a refused call is not counted');
});

test('only verified paid credit raises the limit, and the client cannot set it', async () => {
  const { room, host, phone, storage } = setup({ LINK_FREE_CALLS: '1' });
  room.webSocketMessage(phone, call());
  await settle(phone);
  phone.attachment.pending = [];
  room.webSocketMessage(phone, call());
  assert.equal((await settle(phone)).status, 402);
  await storage.put('usage', { ...(await storage.get('usage')), credits: 5 });
  const restarted = new JacoLinkRoom(room.ctx, { LINK_FREE_CALLS: '1' }); // a restart reads the stored credit
  await restarted.ready;
  const before = phone.sent.length;
  restarted.webSocketMessage(phone, call());
  await settle(phone);
  assert.equal(phone.sent.length, before, 'admitted: the phone gets no refusal');
  assert.equal(host.sent.filter(m => m.type === 'rpc').length, 2);
  const usage = await (await restarted.fetch(new Request('https://internal/usage'))).json();
  assert.equal(usage.used, 2);
  assert.equal(usage.limit, 6);
});
