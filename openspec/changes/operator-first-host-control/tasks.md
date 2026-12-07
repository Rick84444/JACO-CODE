# Tasks (tick only on observed evidence)
- [x] `input_activity` bridge op; ran on the operator host via script and daemon (idle time counted up 1.5 s -> 4.6 s as expected)
- [x] `agents/lib/operator-presence.mjs` with unit tests (`tests/nova/operator-presence.test.mjs`, 5 pass)
- [x] Executor: skip planning while the operator is active; re-check right before every raw input and UIA dispatch; Aura's own dispatch excluded
- [x] `setup-desktop-agentos.ps1 -EnableHostInput`; PowerShell parse 0 errors; bridge self-test ok
- [ ] Live on the operator host: Aura types in Notepad, operator moves the mouse, Aura stops before her next input and resumes after 10 s idle
- [ ] CI green
