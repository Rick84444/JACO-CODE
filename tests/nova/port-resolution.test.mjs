import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { configuration, resolveServicePorts, readResolvedPorts, resolvedPortsFile, portEnvironment, syncTunnelIngress, ROOT } from '../../agents/lib/local-stack.mjs';

function stack(extra = {}) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-ports-'));
  const env = { JACO_DATA_DIR: dataRoot, JACO_GATEWAY_TOKEN: 'x'.repeat(32), JACO_ENABLE_CDP: '0', ...extra };
  return { dataRoot, config: () => configuration(ROOT, env) };
}
const unreachable = async s => ({ id: s.id, state: 'UNREACHABLE' });
const free = async () => true;

test('a foreign listener moves the service to a free port and never blocks startup', async () => {
  const { config } = stack();
  const c = config();
  const runtimePort = c.ports.runtime;
  const moves = await resolveServicePorts(c, { probe: unreachable, occupied: async p => p === runtimePort, owns: () => false, bindable: free });
  assert.equal(moves.length, 1);
  assert.deepEqual({ service: moves[0].service, from: moves[0].from }, { service: 'runtime', from: runtimePort });
  assert.notEqual(c.ports.runtime, runtimePort);
  assert.equal(c.env.PORT, String(c.ports.runtime));
  assert.equal(c.env.JACO_RUNTIME_URL, `http://127.0.0.1:${c.ports.runtime}`);
  assert.equal(c.env.JACO_BASE_URL, c.env.JACO_RUNTIME_URL);
  assert.equal(new Set(Object.values(c.ports)).size, Object.values(c.ports).length, 'resolved ports stay unique');
});

test('the resolution is persisted and every later process reads the same ports', async () => {
  const { config, dataRoot } = stack();
  const first = config();
  const requested = first.ports.runtime;
  await resolveServicePorts(first, { probe: unreachable, occupied: async p => p === requested, owns: () => false, bindable: free });
  assert.ok(fs.existsSync(resolvedPortsFile(dataRoot)));
  const second = config();
  assert.equal(second.ports.runtime, first.ports.runtime);
  assert.equal(second.env.JACO_RUNTIME_URL, first.env.JACO_RUNTIME_URL);
  assert.equal(second.requestedPorts.runtime, requested);
  assert.equal(readResolvedPorts(dataRoot).runtime.requested, requested);
});

test('an operator who changes the requested port is not overridden by an old resolution', async () => {
  const { config, dataRoot } = stack();
  const first = config();
  await resolveServicePorts(first, { probe: unreachable, occupied: async p => p === first.ports.runtime, owns: () => false, bindable: free });
  const env = { JACO_DATA_DIR: dataRoot, JACO_GATEWAY_TOKEN: 'x'.repeat(32), JACO_ENABLE_CDP: '0', PORT: '3555' };
  assert.equal(configuration(ROOT, env).ports.runtime, 3555);
});

test('healthy and owned listeners keep their ports', async () => {
  const { config } = stack();
  const ready = config();
  const before = { ...ready.ports };
  assert.deepEqual(await resolveServicePorts(ready, { probe: async s => ({ id: s.id, state: 'READY' }), occupied: async () => true, owns: () => false, bindable: free }), []);
  assert.deepEqual(ready.ports, before);
  const owned = config();
  assert.deepEqual(await resolveServicePorts(owned, { probe: unreachable, occupied: async () => true, owns: () => true, bindable: free }), []);
  assert.deepEqual(owned.ports, before);
});

test('candidate ports that are occupied or cannot be bound are skipped', async () => {
  const { config } = stack();
  const c = config();
  const start = c.ports.runtime;
  const moves = await resolveServicePorts(c, { probe: unreachable, occupied: async p => p === start || p === start + 1, owns: () => false, bindable: async p => p !== start + 2 });
  assert.equal(moves[0].to, start + 3);
});

test('a real foreign socket on the runtime port is routed around', async () => {
  const foreign = net.createServer().listen(0, '127.0.0.1');
  await new Promise(resolve => foreign.once('listening', resolve));
  try {
    const port = foreign.address().port;
    const { config } = stack({ PORT: String(port) });
    const c = config();
    assert.equal(c.ports.runtime, port);
    const moves = await resolveServicePorts(c);
    assert.ok(moves.some(m => m.service === 'runtime' && m.from === port && m.to !== port));
    assert.ok(foreign.listening, 'the foreign listener is left running');
  } finally { foreign.close(); }
});

test('a moved service returns to its requested port once the foreign listener is gone', async () => {
  const { config, dataRoot } = stack();
  const first = config();
  const requested = first.ports.runtime;
  await resolveServicePorts(first, { probe: unreachable, occupied: async p => p === requested, owns: () => false, bindable: free });
  const moved = first.ports.runtime;
  assert.notEqual(moved, requested);
  const second = config();
  assert.equal(second.ports.runtime, moved, 'the stored fallback applies until startup checks again');
  const moves = await resolveServicePorts(second, { probe: unreachable, occupied: async () => false, owns: () => false, bindable: free });
  assert.deepEqual(moves, [{ service: 'runtime', from: moved, to: requested, reclaimed: true }]);
  assert.equal(second.ports.runtime, requested);
  assert.equal(second.env.JACO_RUNTIME_URL, `http://127.0.0.1:${requested}`);
  assert.equal(readResolvedPorts(dataRoot).runtime, undefined, 'the stale fallback is forgotten');
  assert.equal(config().ports.runtime, requested);
});

test('a moved service that is already running keeps its port, and a still-busy requested port is not reclaimed', async () => {
  const { config } = stack();
  const first = config();
  const requested = first.ports.runtime;
  await resolveServicePorts(first, { probe: unreachable, occupied: async p => p === requested, owns: () => false, bindable: free });
  const running = config();
  const moved = running.ports.runtime;
  assert.deepEqual(await resolveServicePorts(running, { probe: async s => ({ id: s.id, state: 'READY' }), occupied: async () => false, owns: () => false, bindable: free }), []);
  assert.equal(running.ports.runtime, moved);
  const busy = config();
  const moves = await resolveServicePorts(busy, { probe: unreachable, occupied: async p => p === requested, owns: () => false, bindable: free });
  assert.ok(!moves.some(m => m.reclaimed));
  assert.equal(busy.ports.runtime, moved);
});

test('an unhealthy but owned fallback listener prevents reclaim and duplicate runtime startup', async () => {
  const { config } = stack();
  const first = config();
  const requested = first.ports.runtime;
  await resolveServicePorts(first, { probe: unreachable, occupied: async p => p === requested, owns: () => false, bindable: free });
  const recovering = config();
  const fallback = recovering.ports.runtime;
  assert.notEqual(fallback, requested);
  assert.deepEqual(await resolveServicePorts(recovering, {
    probe: unreachable, occupied: async p => p === fallback,
    owns: (_, service) => service.id === 'runtime', bindable: free,
  }), []);
  assert.equal(recovering.ports.runtime, fallback);
});

test('portEnvironment publishes JACO_SEER_URL so the gateway health check follows a moved seer', () => {
  const env = {};
  portEnvironment(env, { runtime: 3000, workplace: 2995, seer: 2999, remote: 2994, a2a: 2998, novaBridge: 4244, cdp: 2996, gateway: 4251, chrome: 9222 });
  assert.equal(env.SEER_URL, 'http://127.0.0.1:2999');
  assert.equal(env.JACO_SEER_URL, 'http://127.0.0.1:2999');
  assert.equal(env.JACO_GATEWAY_URL, 'http://127.0.0.1:4251');
  assert.equal(env.JACO_GATEWAY_PORT, '4251');
});

test('tunnel ingress follows resolved runtime/gateway ports, credentials untouched', () => {
  const yaml = ['tunnel: abc', 'credentials-file: C:\\\\x.json', 'ingress:', '  - hostname: api.example.com', '    service: http://127.0.0.1:4250', '  - hostname: ide.example.com', '    service: http://127.0.0.1:3000', '  - service: http_status:404'].join('\n');
  const { text, changed } = syncTunnelIngress(yaml, { runtime: 3001, gateway: 4251 }, { runtime: 3000, gateway: 4250 });
  assert.match(text, /127\.0\.0\.1:4251/);
  assert.match(text, /127\.0\.0\.1:3001/);
  assert.match(text, /credentials-file/);
  assert.deepEqual(changed, [{ from: 4250, to: 4251 }, { from: 3000, to: 3001 }]);
  // No moves -> identical text, and a foreign ingress port is never rewritten.
  assert.equal(syncTunnelIngress(yaml, { runtime: 3000, gateway: 4250 }, {}).text, yaml);
  assert.equal(syncTunnelIngress('service: http://127.0.0.1:8080', { runtime: 3001, gateway: 4251 }, {}).changed.length, 0);
});

test('a gateway that returns to its requested port takes the tunnel ingress with it', async () => {
  const { config } = stack({ JACO_ENABLE_CHATGPT_GATEWAY: '1' });
  const yaml = port => ['ingress:', '  - hostname: api.example.com', `    service: http://127.0.0.1:${port}`, '  - hostname: other.example.com', '    service: http://127.0.0.1:8080'].join('\n');
  const first = config();
  const requested = first.ports.gateway;
  await resolveServicePorts(first, { probe: unreachable, occupied: async p => p === requested, owns: () => false, bindable: free });
  const moved = first.ports.gateway;
  assert.notEqual(moved, requested);
  const second = config();
  const moves = await resolveServicePorts(second, { probe: unreachable, occupied: async () => false, owns: () => false, bindable: free });
  const { text, changed } = syncTunnelIngress(yaml(moved), second.ports, second.requestedPorts, moves);
  assert.equal(text, yaml(requested));
  assert.deepEqual(changed, [{ from: moved, to: requested }]);
});

test('a port now used by another tunneled service is not remapped by an old move', () => {
  const yaml = 'service: http://127.0.0.1:4251';
  const moves = [{ service: 'runtime', from: 4251, to: 3000 }];
  assert.equal(syncTunnelIngress(yaml, { runtime: 3000, gateway: 4251 }, {}, moves).text, yaml);
});
