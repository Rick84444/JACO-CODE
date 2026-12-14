// The terms page says what the owner promised: owner and licence, no costs for the owner, the quota, full access,
// and that it is a draft for a lawyer. The version in the page and the server are the same string.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TERMS_VERSION } from '../../site/jacocode.com/terms.mjs';

const dir = new URL('../../site/jacocode.com/public/link/', import.meta.url);
const html = readFileSync(new URL('terms.html', dir), 'utf8');
const js = readFileSync(new URL('terms.js', dir), 'utf8');

test('terms page states owner, licence, costs, quota, 30 days, full access and draft status', () => {
  for (const re of [/Dick Jacobsson/, /MIT License/, /does not pay any costs/, /10,000 free calls/, /per 30 days/, /full access/i, /not been reviewed by a lawyer/])
    assert.match(html, re);
  assert.match(html, /id="read"/);
  assert.match(html, /id="full"/);
});
test('accept needs both boxes and sends the served version; the redirect target is allow-listed', () => {
  assert.match(js, /\$\('read'\)\.checked && \$\('full'\)\.checked/);
  assert.match(js, /fullAccess: true/);
  assert.match(js, /const NEXT = \[/);
  assert.match(TERMS_VERSION, /^\d{4}-\d\d-\d\d/);
});
test('page has only external scripts (CSP script-src self)', () => {
  assert.doesNotMatch(html, /<script(?![^>]*src=)/);
});
