import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const bridge = fs.readFileSync(new URL('../../runtime/scripts/windows/jaco-uia-bridge.ps1', import.meta.url), 'utf8');
const focusCase = bridge.slice(bridge.indexOf("'focus' {"), bridge.indexOf("'invoke' {"));
const setValueCase = bridge.slice(bridge.indexOf("'set_value' {"), bridge.indexOf("'toggle' {"));

// Observed on the target host 2026-12-09: Aura's focus on a minimized Windows 11 Notepad failed twice with
// "the target element cannot be focused" and the mission blocked. The window was minimized and, once
// restored, its top-level element was still not keyboard focusable.
test('focus restores a minimized window before focusing it', () => {
  assert.match(bridge, /function Restore-WindowIfMinimized/);
  assert.match(bridge, /WindowVisualState\]::Minimized/);
  assert.match(focusCase, /Restore-WindowIfMinimized -WindowElement \$windowElement/);
  assert.match(focusCase, /restoredFromMinimized/);
  assert.ok(focusCase.indexOf('Restore-WindowIfMinimized') < focusCase.indexOf('.SetFocus()'));
});

test('focus falls back to the first keyboard-focusable descendant', () => {
  assert.match(focusCase, /IsKeyboardFocusable/);
  assert.match(focusCase, /IsKeyboardFocusableProperty, \$true/);
  assert.match(focusCase, /\$focusTarget\.SetFocus\(\)/);
});

test('set_value restores a minimized window before focusing the field', () => {
  assert.ok(setValueCase.indexOf('Restore-WindowIfMinimized') >= 0);
  assert.ok(setValueCase.indexOf('Restore-WindowIfMinimized') < setValueCase.indexOf('$element.SetFocus()'));
});
