import test from 'node:test';
import assert from 'node:assert/strict';
import { focusPlannerToolDescriptions } from '../../agents/lib/context-packet.mjs';

test('HandsOff selects compound names over keyword repetition without hiding schemas', () => {
  const tools = Array.from({ length: 10 }, (_, i) => ({ name: 'other' + i, description: 'vision '.repeat(30), schema: { i } }));
  tools.push({ name: 'laser_vision', description: 'capture' }, { name: 'readFönster', description: 'inspect' });
  const result = focusPlannerToolDescriptions(tools, { goal: 'Laser vision fönster', receipts: [{ input: { tool: 'other9' } }] });
  assert.equal(result[10].description, 'capture');
  assert.equal(result[11].description, 'inspect');
  assert.ok(result[9].description);
  assert.equal(result.filter(t => t.description).length, 8);
  assert.deepEqual(result.map(t => t.schema), tools.map(t => t.schema));
});
