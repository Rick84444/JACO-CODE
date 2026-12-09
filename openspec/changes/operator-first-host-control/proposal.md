# Operator-first control when Aura uses the operator's own computer

## Why
The operator chose to let Aura control their own computer (host-operator mode) instead of a VM: no extra disk, no Windows licence, all programs available. Aura and the operator then share one mouse and keyboard, so the operator needs to be able to stop her instantly without finding a button.

## What changes
- Touching the mouse or keyboard pauses Aura at once: no new step is planned and no input is dispatched until the operator has been idle for `JACO_OPERATOR_RESUME_MS` (default 10 s). Then she continues by observing again.
- New read-only bridge op `input_activity` (Win32 `GetLastInputInfo`) reports milliseconds since the last input in the session. Input counts as the operator's only when it came after Aura's own last dispatch.
- `setup-desktop-agentos.ps1 -EnableHostInput` turns on host mode (raw input on this computer, screen view).
- The existing "Take control" / "Resume Aura" button keeps working as an explicit, longer pause.
- `JACO_OPERATOR_YIELD=0` turns the automatic pause off.
