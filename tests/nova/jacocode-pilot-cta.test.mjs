import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const home = readFileSync(new URL('../../site/jacocode.com/public/index.html', import.meta.url), 'utf8');
const install = readFileSync(new URL('../../site/jacocode.com/public/link/install.html', import.meta.url), 'utf8');
const pilotUrl = 'https://github.com/Rick84444/JACO-CODE/discussions/845';

test('pilot invitation is visible on the public homepage without replacing the install CTA', () => {
  const hero = /<section class="hero">([\s\S]*?)<\/section>/.exec(home)?.[1];
  assert.ok(hero);
  assert.match(hero, /href="\/link\/install.html"/);
  assert.ok(hero.includes('href="' + pilotUrl + '" rel="noopener">Join the Windows preview</a>'));
  assert.match(hero, /No purchase required\. Draft terms and unsigned Windows installer/);
  assert.match(hero, /disposable sample file/);
  assert.equal(home.split(pilotUrl).length - 1, 1);
});

test('install page offers pilot feedback before signed-in readiness and keeps installer warning', () => {
  const steps = install.indexOf('<div class="steps">');
  const pilot = install.indexOf(pilotUrl);
  const ready = install.indexOf('id="ready" hidden');
  assert.ok(steps >= 0 && steps < pilot && pilot < ready);
  assert.ok(install.includes('href="' + pilotUrl + '" rel="noopener" data-sv="Delta i Windows-preview">Join the Windows preview</a>'));
  assert.match(install, /No purchase required\. Draft terms and unsigned Windows installer/);
  assert.match(install, /Use disposable sample files and share no private files or credentials/);
  assert.match(install, /id="download"[^>]*href="\/download\/JACO-Setup.exe"/);
  assert.match(install, /Setup is not Authenticode-signed/);
  assert.match(install, /Never disable security protection/);
  assert.equal(install.split(pilotUrl).length - 1, 1);
});
