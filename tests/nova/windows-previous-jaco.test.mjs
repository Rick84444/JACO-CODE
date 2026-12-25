// Static contract of the setup step that closes an older JACO from another folder. It cannot run PowerShell or Inno
// Setup here: what it checks is that the safety rules are in the files that ship.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = f => fs.readFileSync(new URL('../../windows/product/' + f, import.meta.url), 'utf8');
const script = read('Stop-PreviousJaco.ps1'), iss = read('JACO.iss');

test('the helper only touches JACO node processes of another folder and never deletes files', () => {
  assert.match(script, /Name='node\.exe'/);
  assert.match(script, /health-guardian\|local-stack/);
  assert.match(script, /process\.json/, 'service receipts name the survivors of a launcher that exited');
  assert.match(script, /identity.*success|success.*version/s, 'the port owner counts only when it answers like JACO');
  assert.match(script, /\["\\s\]\|\$\)/, 'a folder matches at a directory boundary');
  assert.match(script, /Test-PortHeld/, 'success also means the port is free');
  assert.match(script, /\$InstallRoot/, 'this installation is excluded');
  assert.doesNotMatch(script, /Remove-Item|Set-Content|Out-File|Move-Item|Rename-Item/);
  assert.match(script, /exit 10/); assert.match(script, /Sort-Object \{ -not \$_\.Guardian \}/, 'guardians first');
});

test('setup stops previous runtime first in one path, never silently, and ships the helper', () => {
  assert.match(iss, /Source: "\{#SourcePath\}Stop-PreviousJaco\.ps1"/);
  assert.equal((iss.match(/procedure CurStepChanged/g) || []).length, 1, 'Inno allows one CurStepChanged');
  assert.match(iss, /if not WizardSilent then\s+begin\s+RunPreviousJaco\('-Report'/);
  assert.match(iss, /if CurStep = ssPostInstall then ClosePreviousJaco/);
  // Dick 2026-12-20: running Setup is the decision; no extra yes/no gate
  // between install and a working computer. Silent installs stop nothing.
  assert.doesNotMatch(iss, /Close it so the new JACO can start/);
  assert.match(iss, /finish login \+ authorization \(Koppla datorn\)/);
  assert.ok(iss.indexOf("'-Report'") < iss.indexOf("'-Stop'"), 'report before stop');
});
