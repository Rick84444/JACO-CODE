import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = p => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8');

test('Aura\'s computer is created from the Start menu, after a question, not during Setup', () => {
  const iss = read('windows/product/JACO.iss');
  assert.doesNotMatch(iss, /auracomputer/);
  assert.ok(iss.includes('Source: "{#SourcePath}aura-computer\\*.ps1"'));
  assert.match(iss, /^Name: "\{userprograms\}\\Create Aura's computer";[^\n]*New-AuraComputer\.ps1"" -Ask"/m);
  const host = read('windows/product/aura-computer/New-AuraComputer.ps1');
  const ask = host.indexOf('Read-Host'), work = host.indexOf("Step 'VirtualBox'");
  assert.ok(ask > 0 && ask < work, 'the question comes before anything is installed or downloaded');
  assert.match(host.slice(ask, work), /exit 0/);
});

test('host script reuses the VirtualBox Windows 11 profile and the guest sandbox mode the executor verifies', () => {
  const host = read('windows/product/aura-computer/New-AuraComputer.ps1');
  assert.match(host, /--ostype Windows11_64 --register --default/);
  assert.match(host, /storagecontrollername0/, 'must attach to the default controller, not add a second SATA');
  assert.match(host, /--clipboard-mode disabled --drag-and-drop disabled/);
  assert.match(host, /unattended', 'install'/);
  assert.match(host, /Remove-Item -LiteralPath \$passwordFile/);
  assert.match(host, /HOST_DISK_TOO_SMALL/);
  const guest = read('windows/product/aura-computer/Initialize-AuraGuest.ps1');
  assert.match(guest, /JACO_AURA_DESKTOP_SANDBOX = 'virtualbox-guest'/);
  assert.match(guest, /JACO_EXECUTOR = 'desktop-agentos'/);
  assert.match(guest, /NODE_MSI_CHECKSUM_MISMATCH/);
  assert.match(guest, /\/JACO\/AuraGuest\/State/);
  const register = read('windows/product/aura-computer/Register-AuraGuest.ps1');
  assert.match(register, /NoLockScreen/, 'a locked screen blinds Laser Vision');
  assert.match(register, /RunLevel Highest/);
});
