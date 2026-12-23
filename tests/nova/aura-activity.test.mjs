import test from 'node:test';
import assert from 'node:assert/strict';
import { createActivityInbox, createActivityPublisher } from '../../agents/lib/aura-activity.mjs';

test('hands-off reports phase and frame age without exporting screen data; expires before steering', () => {
  let clock = 50000, tick, cancelled = false;
  const now = () => clock, inbox = createActivityInbox(now), pulses = [];
  const report = createActivityPublisher({ now, post: p => {pulses.push(p); inbox.accept(p);},
    vision: () => ({ running: true, latest: { at: new Date(49000).toISOString(), pixels:'private', sha256:'private' } }),
    every: f => { tick = f; return 1; }, cancel: () => { cancelled = true; } });
  report('PLANNING','mission-a');
  assert.equal(inbox.snapshot().visionMs,2000);
  assert.ok(!JSON.stringify(pulses).includes('private'));
  clock += 2200; tick();
  assert.equal(inbox.snapshot().visionMs,0);
  report('DESKTOP','mission-a');
  assert.equal(inbox.snapshot().phase,'DESKTOP');
  report('READY',null);
  assert.ok(cancelled);
  assert.equal(inbox.accept(pulses[2]),false);
  assert.equal(inbox.snapshot().missionId,null);
  report('BROWSER','mission-b');
  clock += 7000;
  assert.equal(inbox.snapshot().missionId,null);
});

test('two live publishers cannot silently take over operator input', () => {
  const box = createActivityInbox();
  const a = { phase:'BROWSER', source:crypto.randomUUID(), sentAt:Date.now(), sequence:1, missionId:'mission-a' };
  assert.equal(box.accept({...a,phase:'anything'}),false);
  box.accept(a);
  box.accept({...a, source:crypto.randomUUID(),missionId:'mission-b'});
  assert.deepEqual(box.snapshot(),{missionId:null,phase:'MULTIPLE'});
  box.accept({...a,sequence:2,phase:'READY'});
  assert.equal(box.snapshot().missionId,'mission-b');
});
