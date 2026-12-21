import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const AGENT = new URL('../../agents/hands-off-agent.mjs', import.meta.url).href;
// A fresh process per case: both files are read by a starting Nova.
const boot = (t, files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  const code = `const a=await import(${JSON.stringify(AGENT)});const s=a.loadState();console.log('RESULT '+JSON.stringify({agentId:s.agentId,ticks:s.ticks}));process.exit(0)`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, NOVA_STATE_DIR: dir } });
  const line = r.stdout.split('\n').find(l => l.startsWith('RESULT '));
  return { dir, status: r.status, stderr: r.stderr, state: line && JSON.parse(line.slice(7)), names: fs.readdirSync(dir) };
};
const kept = (r, name) => r.names.filter(n => n.startsWith(`${name}.corrupt-`));

test('state.json filled with NUL bytes after a power loss is set aside and Nova starts', t => {
  const damaged = Buffer.alloc(71870);
  const r = boot(t, { 'state.json': damaged });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.state.agentId, /^nova-/);
  assert.equal(r.state.ticks, 0);
  assert.equal(kept(r, 'state.json').length, 1);
  assert.deepEqual(fs.readFileSync(path.join(r.dir, kept(r, 'state.json')[0])), damaged);
});

test('truncated and non-object state is set aside too', t => {
  for (const body of ['{"ticks": 4', 'null', '[]', '']) {
    const r = boot(t, { 'state.json': body });
    assert.equal(r.status, 0, `${JSON.stringify(body)} ${r.stderr}`);
    assert.equal(kept(r, 'state.json').length, 1, JSON.stringify(body));
  }
});

test('damaged learned routes do not stop Nova', t => {
  const r = boot(t, { 'learned-routes.json': Buffer.alloc(512) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(kept(r, 'learned-routes.json').length, 1);
});

test('valid state is loaded unchanged and nothing is set aside', t => {
  const r = boot(t, { 'state.json': JSON.stringify({ agentId: 'nova-kept', ticks: 42 }), 'learned-routes.json': '{}' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.state, { agentId: 'nova-kept', ticks: 42 });
  assert.equal(r.names.some(n => n.includes('.corrupt-')), false);
});
