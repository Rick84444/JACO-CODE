import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prunePayload } from '../../scripts/prune-windows-payload.mjs';

test('Setup payload drops files the product never loads and keeps everything it does', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-prune-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = rel => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); };
  const drop = [
    'node_modules/viem/_esm/index.js.map',
    'node_modules/viem/_types/index.d.ts',
    'node_modules/viem/index.ts',
    'node_modules/@coinbase/cdp-sdk/a.d.mts',
    'runtime/node_modules/recharts/lib/index.js.map',
    'runtime/gateway/node_modules/zod/index.cjs.map',
  ];
  const keep = [
    'node_modules/viem/_esm/index.js',
    'node_modules/viem/package.json',
    'node_modules/viem/LICENSE',
    // The quality auditor runs tsc against the installed runtime and needs its types.
    'runtime/node_modules/recharts/types/index.d.ts',
    'runtime/node_modules/typescript/lib/lib.dom.d.ts',
    'runtime/gateway/node_modules/zod/index.d.ts',
    // JACO's own code is never touched.
    'runtime/server.ts',
    'runtime/dist/server.cjs.map',
    'agents/lib/view.d.mts',
    'tools/node/node_modules/npm/index.js',
  ];
  for (const rel of [...drop, ...keep]) put(rel);
  const result = prunePayload(root);
  for (const rel of drop) assert.equal(fs.existsSync(path.join(root, rel)), false, `should be removed: ${rel}`);
  for (const rel of keep) assert.equal(fs.existsSync(path.join(root, rel)), true, `must stay: ${rel}`);
  assert.equal(result.removedFiles, drop.length);
});

test('a link inside the payload is never followed', { skip: process.platform === 'win32' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-prune-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-outside-'));
  t.after(() => { for (const d of [root, outside]) fs.rmSync(d, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(outside, 'keep.js.map'), 'x');
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.symlinkSync(outside, path.join(root, 'node_modules', 'linked'));
  prunePayload(root);
  assert.equal(fs.existsSync(path.join(outside, 'keep.js.map')), true);
});

test('the release prunes the staged payload, not the checkout', () => {
  const ps = fs.readFileSync(new URL('../../windows/product/Prepare-Release.ps1', import.meta.url), 'utf8');
  assert.match(ps, /scripts\\prune-windows-payload\.mjs'\) \$Destination/);
  assert.match(ps, /PAYLOAD_PRUNE_FAILED/);
});
