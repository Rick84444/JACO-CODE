import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../../site/jacocode.com/public/index.html', import.meta.url), 'utf8');
test('Android onboarding is Cloud-first and explicitly a preview', () => {
  const section = /<section id="link"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1];
  assert.ok(section, 'Link entry section must exist');
  assert.match(html, /href="#link">Use JACO on Android<\/a>/);
  assert.match(section, /href="\/cloud">Open JACO Cloud on Android \(preview\)/);
  assert.match(section, /same Google account/);
  assert.match(section, /approve the computer once/);
  assert.match(section, /No Termux installation is needed for remote access/);
  assert.match(section, /Google sign-in alone does not grant remote control/);
  assert.match(section, /public availability and mobile voice calls are not yet verified/);
  assert.match(html, /href="\/download\/JACO-Cloud.cmd"/);
  assert.match(html, /optional local Termux runtime/);
});
