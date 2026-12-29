import test from 'node:test';
import assert from 'node:assert/strict';
import { teamQueueView } from '../../runtime/src/server/connected/teamBoard.mjs';

test('open team tasks are listed for chats that only read the plan', () => {
  const board = { connected: true, tasks: [
    { id: 'U-1', subject: 'A', who: ['muse'], status: 'OPEN', updatedAt: null },
    { id: 'U-2', subject: 'B', who: ['claude'], status: 'DONE', updatedAt: null },
    { id: 'U-3', subject: 'C', who: ['chatgpt'], status: 'TAKEN', updatedAt: null }] };
  const view = teamQueueView(board);
  assert.deepEqual(view.open.map(t => t.id), ['U-1']);
  assert.equal(view.openTotal, 1);
  assert.match(view.howToTake, /never approval/);
});
test('nothing is shown without a team list or open tasks', () => {
  assert.equal(teamQueueView({ connected: false, tasks: [] }), null);
  assert.equal(teamQueueView({ connected: true, tasks: [{ id: 'U-2', status: 'DONE' }] }), null);
});
