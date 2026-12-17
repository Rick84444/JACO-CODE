import test from 'node:test';
import assert from 'node:assert/strict';
import { pickActiveMandateId } from '../../agents/desktop-agentos.mjs';

const standing = { id: 'standing', validity: 'STANDING', expiresAt: null };
const timed = { id: 'timed', validity: 'TIMED', expiresAt: '2026-12-17T22:19:00.000Z' };

test('one active mandate is used as is', () => {
  assert.equal(pickActiveMandateId([timed]), 'timed');
  assert.equal(pickActiveMandateId([standing]), 'standing');
});
test('with a timed and the standing mandate active, the standing one governs', () => {
  assert.equal(pickActiveMandateId([timed, standing]), 'standing');
  assert.equal(pickActiveMandateId([standing, timed]), 'standing');
});
test('none active still stops, and two timed ones stay ambiguous', () => {
  assert.throws(() => pickActiveMandateId([]), /ACTIVE_SIGNED_AUTONOMY_MANDATE_REQUIRED/);
  assert.throws(() => pickActiveMandateId([timed, { ...timed, id: 'timed2' }]), /AUTONOMY_MANDATE_AMBIGUOUS/);
});
