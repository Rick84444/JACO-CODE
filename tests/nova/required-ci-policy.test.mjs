import test from 'node:test';
import assert from 'node:assert/strict';
import { docsOnly, verdict } from '../../scripts/required-ci-policy.mjs';

const all = { docs: 'false', scope: 'success', contract: 'success', lite: 'success', debt: 'success', secret: 'success' };
test('docs exemption is narrow and never covers Nova tests, workflows, specifications or mixed changes', () => {
  assert.equal(docsOnly(['docs/demo-guide.md', 'README.md']), true);
  for (const paths of [[], ['docs/guide.md', 'tests/nova/sample.test.mjs'], ['.github/workflows/required-ci.yml'],
    ['docs/architecture/contract.md'], ['docs/specs/release.md'], ['docs/../README.md'], ['docs/image.png']])
    assert.equal(docsOnly(paths), false, JSON.stringify(paths));
});
test('a failed, cancelled or skipped applicable suite never passes', () => {
  assert.deepEqual(verdict(all), []);
  for (const gate of ['scope','contract','lite','debt','secret'])
    for (const status of ['failure','cancelled','skipped','']) assert.ok(verdict({ ...all, [gate]: status }).includes(gate));
  assert.deepEqual(verdict({ ...all, docs: '' }), ['scope-output']);
});
test('a docs-only change can skip the code suites but not failing checks or secret/debt checks', () => {
  const docs = { ...all, docs: 'true', contract: 'skipped', lite: 'skipped' };
  assert.deepEqual(verdict(docs), []);
  assert.deepEqual(verdict({ ...docs, contract: 'failure' }), ['contract']);
  assert.deepEqual(verdict({ ...docs, debt: 'skipped', secret: 'failure' }), ['debt', 'secret']);
});
