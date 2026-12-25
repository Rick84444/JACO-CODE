import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const source=fs.readFileSync(new URL('../../windows/product/Test-InstalledReadOnly.ps1',import.meta.url),'utf8');

test('Windows setup parity rejects different bytes even when file sizes match',{skip:process.platform!=='win32'},t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-upgrade-parity-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const reference=path.join(dir,'reference'), installed=path.join(dir,'installed');
  fs.mkdirSync(reference);fs.mkdirSync(installed);
  fs.writeFileSync(path.join(reference,'server.cjs'),'abc');
  fs.writeFileSync(path.join(installed,'server.cjs'),'xyz');
  const begin=source.indexOf('function Assert-CompleteInstall(');
  const end=source.indexOf('# Something (guardian, sign-in autostart',begin);
  assert.ok(begin>=0&&end>begin);
  const script=path.join(dir,'probe.ps1');
  fs.writeFileSync(script,"$ErrorActionPreference='Stop'\nfunction Get-FileHash { throw 'HASH_CMDLET_UNAVAILABLE' }\n$InstallDir=$env:JACO_FIXTURE_REFERENCE\n$perUser=$env:JACO_FIXTURE_INSTALLED\n"+source.slice(begin,end)+"\nAssert-CompleteInstall 'TEST'\n");
  const run=(referencePath=reference)=>spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',script],{
    env:{...process.env,JACO_FIXTURE_REFERENCE:referencePath,JACO_FIXTURE_INSTALLED:installed},encoding:'utf8',timeout:15000
  });
  const result=run();
  assert.notEqual(result.status,0,'equal length does not prove equal payload');
  assert.match(result.stderr+result.stdout,/CI_SETUP_TEST_LEFT_INCOMPLETE_INSTALL/);
  fs.writeFileSync(path.join(installed,'server.cjs'),'abc');
  const good=run();
  assert.equal(good.status,0,good.stderr);
  const alias=run(reference+'\\..\\reference');
  assert.equal(alias.status,0,'equivalent reference paths must compare by relative directory entries: '+alias.stderr);
  // Only Setup's own top-level generated uninstaller differs between two installs.
  fs.writeFileSync(path.join(reference,'unins000.exe'),'generated A');
  fs.writeFileSync(path.join(installed,'unins000.exe'),'generated B');
  assert.equal(run().status,0,'generated root uninstaller may differ');
  fs.mkdirSync(path.join(reference,'tools'));fs.mkdirSync(path.join(installed,'tools'));
  fs.writeFileSync(path.join(reference,'tools','unins000.exe'),'abc');
  fs.writeFileSync(path.join(installed,'tools','unins000.exe'),'xyz');
  const nested=run();
  assert.notEqual(nested.status,0,'nested packaged executables must not inherit the root uninstaller exemption');
  assert.match(nested.stderr+nested.stdout,/CI_SETUP_TEST_LEFT_INCOMPLETE_INSTALL/);
  fs.writeFileSync(path.join(installed,'tools','unins000.exe'),'abc');
  const hidden=path.join(reference,'hidden.dat');
  fs.writeFileSync(hidden,'opaque bytes');
  const mark=spawnSync('attrib.exe',['+h',hidden],{encoding:'utf8'});
  assert.equal(mark.status,0,mark.stderr);
  const missing=run();
  assert.notEqual(missing.status,0,'hidden payload entries must not disappear from verification');
  assert.match(missing.stderr+missing.stdout,/hidden\.dat/);
  fs.writeFileSync(path.join(installed,'hidden.dat'),'opaque bytes');
  assert.equal(run().status,0);
});
