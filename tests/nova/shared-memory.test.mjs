// Shared memory of the account's chats: kept in a file on the computer, attributed, bounded, and free of secrets.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSharedMemory, MEMORY_MAX_ENTRIES } from '../../runtime/src/server/connected/sharedMemory.mjs';
import { createPlanComments } from '../../runtime/src/server/connected/auraPlan.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-mem-'));

test('chats write and read each other\'s entries, with chat and time, and they survive a restart', () => {
  const file = path.join(dir(), 'm.json');
  const a = createSharedMemory({ file, now: () => new Date('2026-12-13T10:00:00Z') });
  const first = a.add({ text: 'Use port 8080', kind: 'decision', chat: 'ChatGPT A' });
  createSharedMemory({ file }).add({ text: 'Port 8080 is taken by Docker', chat: 'ChatGPT B' });
  const all = createSharedMemory({ file }).list();
  assert.equal(all.total, 2);
  assert.deepEqual([all.entries[0].chat, all.entries[1].chat], ['ChatGPT A', 'ChatGPT B']);
  assert.equal(first.at, '2026-12-13T10:00:00.000Z');
  assert.equal(createSharedMemory({ file }).list({ q: 'docker' }).entries.length, 1);
  assert.equal(createSharedMemory({ file }).list({ kind: 'decision' }).entries.length, 1);
});

test('refuses secrets, bad kinds, empty or oversized text, a full memory; the operator can delete', () => {
  const m = createSharedMemory({ file: path.join(dir(), 'm.json') });
  assert.throws(() => m.add({ text: 'token ghp_' + 'a1'.repeat(18) }), /MEMORY_CONTAINS_SECRET/);
  assert.throws(() => m.add({ text: 'x' }), /MEMORY_TEXT_INVALID/);
  assert.throws(() => m.add({ text: 'x'.repeat(2001) }), /MEMORY_TEXT_INVALID/);
  assert.throws(() => m.add({ text: 'fine text', kind: 'order' }), /MEMORY_KIND_INVALID/);
  const e = m.add({ text: 'fine text', chat: '<script>alert(1)</script>' });
  assert.doesNotMatch(e.chat, /[<>()]/);
  assert.equal(m.remove(e.id), true);
  assert.equal(m.remove(e.id), false);
  const file = path.join(dir(), 'full.json');
  fs.writeFileSync(file, JSON.stringify({ entries: Array.from({ length: MEMORY_MAX_ENTRIES }, (_, i) => ({ id: 'm-' + i, at: '2026-12-13T00:00:00Z', kind: 'note', text: 'x' + i, chat: 'c', source: 'assistant' })) }));
  assert.throws(() => createSharedMemory({ file }).add({ text: 'one more' }), /MEMORY_FULL/);
});

test('a plan comment records which chat wrote it; the link may call exactly the memory routes', () => {
  const c = createPlanComments({ file: path.join(dir(), 'c.json') });
  const saved = c.addAssistant({ graphId: 'g1', text: 'Test observation', chat: 'ChatGPT A', author: 'operator' });
  assert.equal(saved.source, 'assistant ChatGPT A');
  assert.equal(saved.author, 'assistant');
  assert.equal(c.list('g1')[0].author, 'assistant');
  for (const p of ['/api/aura/workbench/link/memory/read', '/api/aura/workbench/link/memory/write', '/api/aura/workbench/link/plan-comment'])
    assert.equal(permittedRemoteCall('POST', p), true, p);
  for (const p of ['/api/aura/workbench/link/memory/delete', '/api/aura/workbench/link/memory/entries'])
    assert.equal(permittedRemoteCall('POST', p) || permittedRemoteCall('GET', p), false, 'operator-only: ' + p);
});

test('an entry can belong to a goal and be found by it', () => {
  const m = createSharedMemory({ file: path.join(dir(), 'm.json') });
  m.add({ text: 'Built the page', kind: 'result', goalId: 'graph-1', chat: 'A' });
  m.add({ text: 'Unrelated note', chat: 'B' });
  assert.equal(m.list({ goalId: 'graph-1' }).entries.length, 1);
  assert.equal(m.list({ goalId: 'graph-1' }).entries[0].goalId, 'graph-1');
  assert.throws(() => m.add({ text: 'bad goal', goalId: 'a b/c' }), /MEMORY_GOAL_INVALID/);
});
