import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';
import { JacoLinkRoom } from '../../site/jacocode.com/link.mjs';
import { createGrantStore } from '../../site/jacocode.com/oauth-grant-store.mjs';

class Store {
  constructor() { this.data = new Map(); }
  get(k) { return Promise.resolve(this.data.get(k)); } put(k, v) { this.data.set(k, v); return Promise.resolve(); } delete(k) { this.data.delete(k); return Promise.resolve(); }
  list({ prefix } = {}) { return Promise.resolve(new Map([...this.data].filter(([k]) => k.startsWith(prefix || '')))); }
  transaction(fn) { return fn(this); }
}
class HostSock {
  constructor() { this.attachment = { role: 'host', deviceId: 'abcdefghijklmnopqr', sessionId: 's' }; this.sent = []; this.readyState = 1; this.handlers = {}; }
  deserializeAttachment() { return this.attachment; } serializeAttachment(v) { this.attachment = v; }
  on(n, f) { this.handlers[n] = f; } send(v) { this.sent.push(JSON.parse(v)); } close() {}
}

test('the desktop reads the account\'s connected chats and disconnects one over the host socket', async () => {
  const storage = new Store();
  const grants = createGrantStore(storage);
  const ids = ['a', 'b'].map(c => c.repeat(22)), h = 'h'.repeat(43);
  for (const [i, [id, name, uri]] of [[ids[0], 'ChatGPT', 'https://chatgpt.com/cb'], [ids[1], 'Claude', 'https://claude.ai/cb']].entries()) {
    await grants.issue({ id, codeHash: h, challenge: h, clientId: 'c' + i, clientName: name, redirectUri: uri, scopes: ['jaco.read'] });
    await grants.redeem({ id, codeHash: h, challenge: h, clientId: 'c' + i, redirectUri: uri, access: String(i).repeat(43), refresh: String(i + 5).repeat(43) });
  }
  const roomSocket = new HostSock();
  const room = new JacoLinkRoom({ storage, getWebSockets: () => [roomSocket] }, {});

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chats-'));
  const file = path.join(dir, 'host.json');
  fs.writeFileSync(file, JSON.stringify({ hostToken: 'x'.repeat(100), deviceId: 'abcdefghijklmnopqr' }));
  const wire = new HostSock();
  const host = createJacoLinkHost({ file, websocketFactory: () => wire });
  host.resume(); wire.handlers.open();
  // Carry frames between the two ends.
  const pump = async () => {
    for (const m of wire.sent.splice(0)) if (/^chats_/.test(m.type)) { await room.webSocketMessage(roomSocket, JSON.stringify(m)); }
    for (const m of roomSocket.sent.splice(0)) wire.handlers.message(Buffer.from(JSON.stringify(m)));
  };
  let pending = host.chats(); await pump(); let list = await pending;
  assert.deepEqual(list.assistants.map(a => a.label).sort(), ['ChatGPT', 'Claude']);
  assert.equal(JSON.stringify(list).includes('redirect'), false);
  const first = host.chats(), second = host.chats();
  const requests = wire.sent.splice(0).filter(m => m.type === 'chats_request');
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0].requestId, requests[1].requestId);
  for (const request of requests) await room.webSocketMessage(roomSocket, JSON.stringify(request));
  const responses = roomSocket.sent.splice(0);
  assert.deepEqual(responses.map(r => r.requestId), requests.map(r => r.requestId));
  for (const response of responses.reverse()) wire.handlers.message(Buffer.from(JSON.stringify(response)));
  for (const result of await Promise.all([first, second])) assert.equal(result.assistants.length, 2);
  pending = host.revokeChat(ids[0]); await pump(); list = await pending;
  assert.deepEqual(list.assistants.map(a => a.label), ['Claude']);
  await assert.rejects(host.revokeChat('../x'), /INVALID_CHAT_ID/);
  host.stop();
});

test('the installer registers jaco:// and the launcher only accepts fixed addresses', () => {
  const iss = fs.readFileSync('windows/product/JACO.iss', 'utf8'), vbs = fs.readFileSync('windows/product/JACO-launch.vbs', 'utf8'), ps = fs.readFileSync('windows/product/Start-JACO.ps1', 'utf8');
  assert.match(iss, /Software\\Classes\\jaco"; ValueType: string; ValueName: "URL Protocol"/);
  assert.match(iss, /shell\\open\\command"[^\n]*JACO-launch\.vbs"" ""%1"""/);
  assert.match(vbs, /\^jaco:\/\/open\(\/\(chats\|aura\|ide\)\)\?\/\?\$/);
  assert.match(ps, /\^jaco:\/\/open\(\/\(chats\|aura\|ide\)\)\?\/\?\$/);
  for (const hostile of ['jaco://open/chats" & calc', 'jaco://evil', 'jaco://open/../x']) assert.equal(/^jaco:\/\/open(\/(chats|aura|ide))?\/?$/i.test(hostile), false);
});

test('the hub puts install, connected chats, token and computers on one page', () => {
  const html = fs.readFileSync('site/jacocode.com/public/link/assistants.html', 'utf8');
  for (const id of ['download', 'opendesktop', 'granted', 'address', 'tokenform', 'computers']) assert.match(html, new RegExp('id="' + id + '"'));
  assert.match(html, /href="\/download\/JACO-Setup\.exe"/);
  assert.match(fs.readFileSync('site/jacocode.com/public/link/assistants.js', 'utf8'), /jaco:\/\/open\/chats/);
});

test('the tools that run on the computer are listed for the operator and never shareable', async () => {
  const { createLinkConnections } = await import('../../runtime/src/server/connected/linkConnections.mjs');
  const defs = { shell: { command: 'node', args: ['x'] }, github: { command: 'npx', args: ['gh'] } };
  const host = { servers: () => defs, status: () => [{ id: 'shell', name: 'Raw shell', builtIn: true, agentAccess: 'write', tools: [1, 2] }, { id: 'github', name: 'GitHub', agentAccess: 'read', tools: [] }], onConfigChange() {} };
  const links = createLinkConnections({ host, file: path.join(os.tmpdir(), 'lc-' + Date.now() + '.json') });
  assert.deepEqual(links.local().map(l => l.id), ['shell']);
  assert.deepEqual(links.choices().map(c => c.id), ['github']);
  assert.throws(() => links.setShared('shell', 'full', 'x'));
});
