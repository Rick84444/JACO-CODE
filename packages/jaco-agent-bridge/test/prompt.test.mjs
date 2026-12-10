import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createAsker } from '../src/prompt.mjs';

test('a timed-out prompt does not swallow the next prompt', async () => {
  const input = new PassThrough(), output = new PassThrough();
  output.resume();
  const asker = createAsker({ input, output });
  try {
    await assert.rejects(asker.ask('Accept first? ', { timeoutMs: 100 }), /PROMPT_TIMEOUT/);
    const second = asker.ask('Accept second? ', { timeoutMs: 5000 });
    input.write('y\n');
    assert.equal(await second, 'y');
    const third = asker.ask('Name? ');
    input.write('Echo\n');
    assert.equal(await third, 'Echo');
  } finally { asker.close(); }
});
