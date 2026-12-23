// JACO is proprietary. Every place that states JACO's own licence must say the same thing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');

test('the licence reserves all rights and keeps earlier MIT versions and third parties intact', () => {
  const text = read('LICENSE');
  for (const re of [/All rights reserved/, /cb503a120c19b633132f3e1c1354faef72354b66/, /Third-party components keep their own licenses/]) assert.match(text, re);
  for (const copy of ['extensions/jaco-vscode/LICENSE', 'packages/jaco-browser-mcp/LICENSE']) assert.equal(read(copy), text);
  assert.match(read('runtime/src/lib/vendor/headaudio/LICENSE'), /MIT License/);
});

test('package metadata points at the licence file', () => {
  for (const file of ['package.json', 'extensions/jaco-vscode/package.json', 'packages/jaco-browser-mcp/package.json']) assert.equal(JSON.parse(read(file)).license, 'SEE LICENSE IN LICENSE');
  for (const file of ['package-lock.json', 'packages/jaco-browser-mcp/package-lock.json']) assert.equal(JSON.parse(read(file)).packages[''].license, 'SEE LICENSE IN LICENSE');
});

test('public pages do not call JACO open source or MIT licensed', () => {
  const site = 'site/jacocode.com/public/';
  for (const file of [site + 'index.html', site + 'agents.html', site + 'llms.txt', site + 'link/terms.html', 'public/organization.jsonld', 'runtime/public/organization.jsonld', 'public/brand-facts.json', 'runtime/public/brand-facts.json'])
    assert.doesNotMatch(read(file), /open[- ]source|\(MIT\)|MIT licen[sc]e|opensource\.org|"MIT/i, file);
});
