import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const js = readFileSync(new URL('../../site/jacocode.com/public/link/remote.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../../site/jacocode.com/public/link/remote.html', import.meta.url), 'utf8');
const money = new RegExp(js.match(/const MONEY=\/(.*)\/i;/)[1], 'i');

test('auto-approve is off by default and money is never auto-approved', () => {
  assert.match(js, /localStorage\.getItem\('jaco\.autoApprove'\)==='1'/);
  for (const t of ['A payment or wallet', 'Stripe checkout', 'Pay invoice', 'FINANCIAL']) assert.ok(money.test(t), t);
  for (const t of ['Write file in project', 'Run tests', 'Commit to own branch']) assert.ok(!money.test(t), t);
});
test('Gameboard refreshes live and the toggle exists', () => {
  assert.match(js, /current==='plan'\)await refreshPlan\(\)/);
  assert.match(html, /id="auto-approve"/);
});
