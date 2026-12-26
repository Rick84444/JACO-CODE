// Pairing conditions explain the terms and scoped consent. The product shows the actual quota and paid availability;
// this page must not promise a deployed payment flow or grant blanket access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TERMS_VERSION } from '../../site/jacocode.com/terms.mjs';

const dir = new URL('../../site/jacocode.com/public/link/', import.meta.url);
const html = readFileSync(new URL('terms.html', dir), 'utf8');
const js = readFileSync(new URL('terms.js', dir), 'utf8');

test('terms explain scoped consent, costs, quota visibility and draft status', () => {
  for (const re of [/Dick Jacobsson/, /program code is proprietary/, /does not pay any costs/, /shows your current plan and allowance/,
    /If payment is available/, /does not create a file mandate/, /choose the permissions as described in section 2/i, /not a sandbox/, /not been reviewed by a lawyer/])
    assert.match(html, re);
  assert.doesNotMatch(html, /MIT License|MIT-licensen/);
  assert.doesNotMatch(html, /I give full access|Payment is not switched on yet/);
  assert.match(html, /id="read"/);
  assert.match(html, /id="full"/); // Historic field is a wire-level acknowledgement, not an access grant.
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
