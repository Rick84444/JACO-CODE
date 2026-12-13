import test from 'node:test';
import assert from 'node:assert/strict';

test('required CI negative control: this deliberately fails and its PR must not merge', () => {
  assert.strictEqual('intentional negative control', 'merge permitted');
});
