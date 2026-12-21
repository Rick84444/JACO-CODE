import test from 'node:test';
import assert from 'node:assert/strict';
import { goalsToShow } from '../../runtime/src/server/connected/auraPlan.mjs';

const graphs = Array.from({ length: 12 }, (_, i) => ({ id: `g${i}`, updated_at: 1000 - i }));

test('an order written on an old goal brings it into the list the operator sees', () => {
  assert.ok(!goalsToShow(graphs, []).some(g => g.id === 'g11'));
  const shown = goalsToShow(graphs, [{ graphId: 'g11', at: new Date(2000 * 1000).toISOString() }]);
  assert.equal(shown[0].id, 'g11');
  assert.equal(shown.length, 10);
});

test('an old comment or a broken date never moves a goal, and the input keeps its order', () => {
  const before = graphs.map(g => g.id);
  const shown = goalsToShow(graphs, [{ graphId: 'g11', at: new Date(1000).toISOString() }, { graphId: 'g10', at: 'x' }]);
  assert.deepEqual(shown.map(g => g.id), before.slice(0, 10));
  assert.deepEqual(graphs.map(g => g.id), before);
});
