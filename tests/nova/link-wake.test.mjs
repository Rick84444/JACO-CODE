import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { JacoLinkRoom } from '../../site/jacocode.com/link.mjs';
import { validateWakeProfile, validateWakeRequest, pickHelpers, wakeAdvice, validMac } from '../../site/jacocode.com/wake.mjs';
import { magicPacket, networkOf, primaryInterface, describeWake, sendMagicPacket } from '../../runtime/src/server/connected/wakeSupport.mjs';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';

const T = 'targetdevice0000001', H = 'helperdevice0000001', OTHER = 'otherhomedev0000001';
const profile = (mac = 'aa:bb:cc:dd:ee:01', extra = {}) => ({ mac, subnet: '192.168.1.0/24', link: 'ethernet', wol: true, fastStartup: false, ...extra });

class Store {
  constructor() { this.data = new Map(); }
  get(k) { return Promise.resolve(this.data.get(k)); }
  put(k, v) { this.data.set(k, v); return Promise.resolve(); }
  delete(k) { this.data.delete(k); return Promise.resolve(); }
  setAlarm() { return Promise.resolve(); }
  transaction(fn) { return Promise.resolve(fn(this)); }
  list({ prefix } = {}) { return Promise.resolve(new Map([...this.data].filter(([k]) => k.startsWith(prefix || '')))); }
}
class Socket {
  constructor(role, deviceId = null, extra = {}) { this.attachment = { role, deviceId, sessionId: role + (deviceId || '') + '-s', pending: [], ...extra }; this.sent = []; }
  deserializeAttachment() { return this.attachment; }
  serializeAttachment(v) { this.attachment = structuredClone(v); }
  send(v) { this.sent.push(JSON.parse(v)); }
  close() {}
}
function room() {
  const storage = new Store(), sockets = [];
  return { storage, sockets, instance: new JacoLinkRoom({ storage, getWebSockets: () => sockets }) };
}
const msg = (instance, ws, value) => instance.webSocketMessage(ws, JSON.stringify(value));

test('wake profile and request validation', () => {
  assert.equal(validMac('aa:bb:cc:dd:ee:01'), true);
  assert.equal(validMac('ff:ff:ff:ff:ff:ff'), false);
  assert.equal(validMac('01:00:5e:00:00:01'), false); // multicast
  assert.equal(validateWakeProfile(profile()).ok, true);
  assert.equal(validateWakeProfile(profile('nope')).ok, false);
  assert.equal(validateWakeProfile({ ...profile(), subnet: '999.1.1.0/24' }).ok, false);
  assert.equal(validateWakeRequest({ type: 'wake', id: 'request-0001', target: T }).ok, true);
  assert.equal(validateWakeRequest({ type: 'wake', id: 'x', target: T }).ok, false);
  assert.equal(wakeAdvice(profile('aa:bb:cc:dd:ee:01', { link: 'wifi' })), 'WIFI_RARELY_WORKS');
  assert.equal(wakeAdvice(profile('aa:bb:cc:dd:ee:01', { wol: false })), 'WOL_DISABLED');
  assert.equal(wakeAdvice(profile('aa:bb:cc:dd:ee:01', { fastStartup: true })), 'FAST_STARTUP_ON');
  assert.equal(wakeAdvice(profile()), 'OK');
});

test('helpers must share subnet and public address; cable ranks first', () => {
  const target = { deviceId: T, profile: profile(), netId: 'n1' };
  const list = [
    { deviceId: H, online: true, netId: 'n1', profile: profile('aa:bb:cc:dd:ee:02', { link: 'wifi' }) },
    { deviceId: 'cabled0000000001', online: true, netId: 'n1', profile: profile('aa:bb:cc:dd:ee:03') },
    { deviceId: OTHER, online: true, netId: 'n2', profile: profile('aa:bb:cc:dd:ee:04') },
    { deviceId: 'asleep0000000001', online: false, netId: 'n1', profile: profile('aa:bb:cc:dd:ee:05') },
    { deviceId: T, online: true, netId: 'n1', profile: profile() },
  ];
  assert.deepEqual(pickHelpers(target, list).map(c => c.deviceId), ['cabled0000000001', H]);
});

test('room wakes an offline computer through a helper on the same network and verifies it', async () => {
  const { instance, storage, sockets } = room();
  await storage.put('device:' + T, { label: 'Desktop' });
  await storage.put('device:' + H, { label: 'Pi' });
  const target = new Socket('host', T, { netId: 'n1' }), helper = new Socket('host', H, { netId: 'n1' });
  sockets.push(target, helper);
  await msg(instance, target, { type: 'wake_profile', profile: profile('aa:bb:cc:dd:ee:01') });
  await msg(instance, helper, { type: 'wake_profile', profile: profile('aa:bb:cc:dd:ee:02', { link: 'ethernet' }) });
  await msg(instance, target, { type: 'wake_profile', profile: { mac: 'bad' } }); // ignored, keeps the good one
  assert.equal((await storage.get('wake:' + T)).mac, 'aa:bb:cc:dd:ee:01');
  sockets.splice(sockets.indexOf(target), 1); // the computer goes to sleep
  const phone = new Socket('phone');
  sockets.push(phone);

  const status = await (await instance.fetch(new Request('https://internal/wake-status'))).json();
  const entry = status.computers.find(c => c.deviceId === T);
  assert.equal(entry.online, false);
  assert.equal(entry.wake.ready, true);
  assert.equal(JSON.stringify(status).includes('aa:bb:cc:dd:ee'), false, 'the MAC never reaches the phone');

  await msg(instance, phone, { type: 'wake', id: 'wake-request-1', target: T });
  assert.equal(phone.sent.at(-1).state, 'REQUESTED');
  assert.deepEqual(helper.sent.at(-1), { type: 'wake_request', id: 'wake-request-1', mac: 'aa:bb:cc:dd:ee:01' });
  await msg(instance, phone, { type: 'wake', id: 'wake-request-2', target: T });
  assert.equal(phone.sent.at(-1).state, 'COOLDOWN');
  await msg(instance, target, { type: 'wake_sent', id: 'wake-request-1', sent: true }); // wrong sender is ignored
  assert.notEqual(phone.sent.at(-1).state, 'SENT');
  await msg(instance, helper, { type: 'wake_sent', id: 'wake-request-1', sent: true });
  assert.equal(phone.sent.at(-1).state, 'SENT');
  await instance.confirmWake(T); // the computer reconnects
  assert.equal(phone.sent.at(-1).state, 'WOKE');
  assert.ok((await storage.get('wake:' + T)).verifiedAt);
});

test('room refuses without a helper, for assistants, for online or unknown computers', async () => {
  const { instance, storage, sockets } = room();
  await storage.put('device:' + T, { label: 'Desktop' });
  await storage.put('wake:' + T, { ...profile(), netId: 'n1' });
  const phone = new Socket('phone'), assistant = new Socket('phone', null, { assistant: true });
  sockets.push(phone, assistant);
  await msg(instance, phone, { type: 'wake', id: 'wake-request-1', target: T });
  assert.equal(phone.sent.at(-1).state, 'NO_HELPER');
  await msg(instance, assistant, { type: 'wake', id: 'wake-request-2', target: T });
  assert.equal(assistant.sent.at(-1).state, 'NOT_PERMITTED');
  await msg(instance, phone, { type: 'wake', id: 'wake-request-3', target: 'unknowndevice000001' });
  assert.equal(phone.sent.at(-1).state, 'UNKNOWN_DEVICE');
  sockets.push(new Socket('host', T, { netId: 'n1' }));
  await msg(instance, phone, { type: 'wake', id: 'wake-request-4', target: T });
  assert.equal(phone.sent.at(-1).state, 'ALREADY_ONLINE');
  const other = new Socket('host', OTHER, { netId: 'n2' });
  await storage.put('device:' + OTHER, { label: 'Other' });
  await storage.put('wake:' + OTHER, { ...profile('aa:bb:cc:dd:ee:09'), netId: 'n2' });
  sockets.splice(0, sockets.length, phone, other);
  await msg(instance, phone, { type: 'wake', id: 'wake-request-5', target: T });
  assert.equal(phone.sent.at(-1).state, 'NO_HELPER', 'a device on another home network is never used');
});

test('magic packet, network maths and interface choice', () => {
  const packet = magicPacket('aa:bb:cc:dd:ee:01');
  assert.equal(packet.length, 102);
  assert.deepEqual([...packet.subarray(0, 6)], [255, 255, 255, 255, 255, 255]);
  assert.deepEqual([...packet.subarray(96)], [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0x01]);
  assert.throws(() => magicPacket('nope'), /WAKE_MAC_INVALID/);
  assert.deepEqual(networkOf('192.168.1.57', '255.255.255.0'), { subnet: '192.168.1.0/24', broadcast: '192.168.1.255' });
  const interfaces = {
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1', netmask: '255.0.0.0', mac: '00:00:00:00:00:00' }],
    docker0: [{ family: 'IPv4', internal: false, address: '8.8.8.8', netmask: '255.0.0.0', mac: 'aa:bb:cc:dd:ee:09' }],
    eth0: [{ family: 'IPv4', internal: false, address: '192.168.1.57', netmask: '255.255.255.0', mac: 'AA:BB:CC:DD:EE:01' }],
  };
  assert.deepEqual(primaryInterface(interfaces), { name: 'eth0', mac: 'aa:bb:cc:dd:ee:01', subnet: '192.168.1.0/24', broadcast: '192.168.1.255' });
});

test('Windows adapter facts are read through PowerShell and fail soft', async () => {
  const interfaces = { Ethernet: [{ family: 'IPv4', internal: false, address: '10.0.0.5', netmask: '255.255.255.0', mac: 'aa:bb:cc:dd:ee:01' }] };
  const run = (cmd, args, options, cb) => { assert.equal(cmd, 'powershell.exe'); cb(null, JSON.stringify({ media: '802.3', wol: 'Enabled', fast: 1 })); };
  assert.deepEqual(await describeWake({ interfaces, platform: 'win32', run }),
    { mac: 'aa:bb:cc:dd:ee:01', subnet: '10.0.0.0/24', link: 'ethernet', wol: true, fastStartup: true });
  const broken = (cmd, args, options, cb) => cb(new Error('no powershell'), '');
  assert.deepEqual(await describeWake({ interfaces, platform: 'win32', run: broken }),
    { mac: 'aa:bb:cc:dd:ee:01', subnet: '10.0.0.0/24', link: 'unknown', wol: null, fastStartup: null });
  assert.equal(await describeWake({ interfaces: {}, platform: 'linux' }), null);
});

test('magic packet goes out as UDP broadcast on ports 9 and 7', async () => {
  const sent = [];
  const createSocket = () => Object.assign(new EventEmitter(), {
    bind: (_p, cb) => cb(), setBroadcast() {}, close() {},
    send: (buf, port, host, cb) => { sent.push([buf.length, port, host]); cb(); },
  });
  const targets = await sendMagicPacket('aa:bb:cc:dd:ee:01', { broadcast: '192.168.1.255', createSocket });
  assert.deepEqual(targets, ['192.168.1.255', '255.255.255.255']);
  assert.equal(sent.length, 4);
  assert.ok(sent.every(([len]) => len === 102));
});

test('host reports its wake profile and sends a packet only for a valid request', async () => {
  const websocket = Object.assign(new EventEmitter(), { readyState: 1, sent: [], send(v) { this.sent.push(JSON.parse(v)); }, close() {} });
  const woken = [];
  const wake = { describe: async () => profile(), wake: async mac => { woken.push(mac); } };
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-wake-'));
  const file = path.join(dir, 'host.json');
  fs.writeFileSync(file, JSON.stringify({ hostToken: 'x'.repeat(100), deviceId: 'abcdefghijklmnopqr' }));
  const host = createJacoLinkHost({ file, wake, websocketFactory: () => websocket, schedule: () => 1, cancel() {} });
  host.resume();
  websocket.emit('open');
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(websocket.sent[0], { type: 'wake_profile', profile: profile() });
  websocket.emit('message', Buffer.from(JSON.stringify({ type: 'wake_request', id: 'wake-request-1', mac: 'AA:BB:CC:DD:EE:07' })));
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(woken, ['aa:bb:cc:dd:ee:07']);
  assert.deepEqual(websocket.sent.at(-1), { type: 'wake_sent', id: 'wake-request-1', sent: true });
  websocket.emit('message', Buffer.from(JSON.stringify({ type: 'wake_request', id: 'x', mac: 'aa:bb:cc:dd:ee:07' })));
  await new Promise(r => setTimeout(r, 10));
  assert.equal(woken.length, 1, 'a malformed request id sends nothing');
  host.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});
