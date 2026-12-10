// Terminal questions for the CLI: one shared line reader (piped answers are not lost between questions), optional
// hidden input, and a timeout that cancels the pending question so later questions still work.
import { createInterface } from 'node:readline';

export function createAsker({ input = process.stdin, output = process.stdout } = {}) {
  let rl = null, muted = false;
  const tty = Boolean(input.isTTY);

  function reader() {
    if (rl) return rl;
    rl = createInterface({ input, output, terminal: tty });
    const write = rl._writeToOutput?.bind(rl);
    if (write) rl._writeToOutput = (s) => { if (!muted) write(s); };
    return rl;
  }

  function ask(question, { hidden = false, timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      const r = reader();
      const ac = new AbortController();
      let timer = null;
      if (timeoutMs) {
        timer = setTimeout(() => {
          muted = false;
          ac.abort(); // cancels the pending question; otherwise readline ignores every later question
          output.write('\n');
          reject(new Error('PROMPT_TIMEOUT'));
        }, timeoutMs);
      }
      r.question(question, { signal: ac.signal }, (answer) => {
        clearTimeout(timer);
        if (hidden && muted) output.write('\n');
        muted = false;
        resolve(answer.trim());
      });
      if (hidden && tty) muted = true;
    });
  }

  return { ask, close() { rl?.close(); rl = null; muted = false; } };
}
