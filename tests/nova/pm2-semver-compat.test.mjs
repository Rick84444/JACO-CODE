import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
const require=createRequire(import.meta.url);
const manifest=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url)));
const lock=JSON.parse(readFileSync(new URL('../../package-lock.json',import.meta.url)));

test('PM2 has a scoped same-major semver security override and no vulnerable nested lock entry',()=>{
  assert.equal(manifest.overrides.pm2.semver,'7.8.6');
  assert.equal(lock.packages['node_modules/pm2'].version,'7.1.4');
  assert.ok(!lock.packages['node_modules/pm2/node_modules/semver']);
  assert.equal(lock.packages['node_modules/semver'].version,'7.8.6');
});

let pm2;
try{pm2=require.resolve('pm2/package.json');}catch{}
test('installed PM2 resolves the fixed semver and its type-stripping/version operations remain compatible',{skip:!pm2&&'PM2 optional dependency not installed'},()=>{
  const dep=createRequire(pm2);
  assert.equal(dep('semver/package.json').version,'7.8.6');
  const semver=dep('semver');
  const {supportLevel}=dep(path.join(path.dirname(pm2),'lib','tools','typestrip.js'));
  for(const [version,expected] of [['22.5.0',false],['22.6.0','flag'],['22.17.0','flag'],['22.18.0','native'],['23.5.0','flag'],['23.6.0','native'],['24.0.0','native']]){
    assert.equal(supportLevel(version),expected,version);
  }
  assert.equal(semver.inc('2.3.4','minor'),'2.4.0');
  assert.equal(semver.lt('1.1.24','1.1.25'),true);
  assert.equal(semver.lt('1.1.25','1.1.25'),false);
});