import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { operatorPresence, createOperatorPresence } from '../../agents/lib/operator-presence.mjs';

test('operator input after Aura\'s last dispatch pauses Aura until the operator is idle', () => {
  // Operator moved the mouse 1 s ago; Aura last typed 5 s ago.
  const active = operatorPresence({ idleMs: 1000, now: 100_000, auraLastInputAt: 95_000, resumeAfterMs: 10_000 });
  assert.equal(active.active, true); assert.equal(active.reason, 'OPERATOR_ACTIVE'); assert.equal(active.resumeInMs, 9000);
  // Same operator input, 10 s later: Aura resumes.
  assert.equal(operatorPresence({ idleMs: 10_000, now: 109_000, auraLastInputAt: 95_000, resumeAfterMs: 10_000 }).active, false);
});

test('Aura\'s own input is not mistaken for the operator\'s', () => {
  // The last input in the session is Aura's own dispatch that ended 200 ms ago.
  assert.equal(operatorPresence({ idleMs: 250, now: 50_000, auraLastInputAt: 49_800 }).active, false);
});

test('unknown input state pauses Aura rather than letting her act blind', () => {
  assert.equal(operatorPresence({ idleMs: NaN }).reason, 'OPERATOR_PRESENCE_UNKNOWN');
});

test('presence tracker ignores input during Aura\'s dispatch and detects the operator afterwards', async () => {
  let t = 10_000, idle = 60_000;
  const p = createOperatorPresence({ readIdle: async () => ({ ok: true, idleMs: idle }), now: () => t, resumeAfterMs: 5000 });
  assert.equal((await p.check()).active, false);
  // Aura dispatches; the session's last input becomes her own.
  await p.dispatch(async () => { t += 300; idle = 0; });
  t += 100; idle = 100;
  assert.equal((await p.check()).active, false, 'own input must not pause');
  // Operator grabs the mouse 2 s later.
  t += 2000; idle = 0;
  assert.equal((await p.check()).active, true);
  t += 6000; idle = 6000;
  assert.equal((await p.check()).active, false, 'resumes after idle period');
  const broken = createOperatorPresence({ readIdle: async () => ({ ok: false, error: 'BRIDGE_TIMEOUT' }) });
  assert.equal((await broken.check()).active, true);
});

test('executor yields before planning and before every dispatch in host mode', () => {
  const src = fs.readFileSync(new URL('../../agents/desktop-agentos.mjs', import.meta.url), 'utf8');
  assert.match(src, /skipped:'operator_active'/);
  assert.match(src, /OPERATOR_ACTIVE_AURA_YIELDED/);
  assert.match(src, /virtualInput\.mode !== 'host-operator'/);
  assert.match(src, /ownInput\(\(\) => legacyExecuteTask/);
  assert.match(src, /ownInput\(\(\) => executeDesktopAction/);
  const bridge = fs.readFileSync(new URL('../../agents/input-bridge.ps1', import.meta.url), 'utf8');
  assert.match(bridge, /'input_activity' \{/);
  assert.match(bridge, /GetLastInputInfo/);
});
