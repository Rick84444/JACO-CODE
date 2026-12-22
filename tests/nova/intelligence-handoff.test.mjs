import test from 'node:test';
import assert from 'node:assert/strict';
import { handoffIntent, receiptTarget } from '../../runtime/src/lib/intelligenceHandoff.mjs';

test('route explicit background and multi-action imperatives in Swedish and English', () => {
  for (const text of ['Bygg en editor, testa och dokumentera', 'Aura, granska filen och verifiera resultatet', 'Implement a parser and then test it']) {
    assert.equal(handoffIntent(text), 'multi', text);
  }
  assert.equal(handoffIntent('Kör i bakgrunden: granska projektet'), 'background');
  assert.equal(handoffIntent('Run in the background: check imports'), 'background');
});
test('keep questions, examples, controls and negation conversational', () => {
  for (const text of ['Granska filen', 'Bygg och testa?', 'Bygg inte och testa', 'Explain how to build and test', '"Build and test"', '/stop','Build and test\nexample','Stoppa uppdraget']) {
    assert.equal(handoffIntent(text), null, text);
  }
});
test('only structured system receipts link to a goal', () => {
  assert.equal(receiptTarget({role:'system',meta:'intelligence:abc-123'}),'abc-123');
  assert.equal(receiptTarget({role:'assistant',meta:'intelligence:abc-123'}),null);
  assert.equal(receiptTarget({role:'system',meta:'intelligence:../other'}),null);
});
