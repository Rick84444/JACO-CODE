# Tasks (tick only on observed evidence)

- [x] Continuous perception module with change detection and consequence wait (`tests/nova/laser-vision-perception.test.mjs`, 11 pass)
- [x] Executor wiring: separate capture worker, worker replacement, `visualConsequence` on raw input receipts
- [x] Operator view prefers the continuous frame; shows without an active mission
- [x] VirtualBox guest identity in grant, setup script and acceptance probe
- [x] Real Win32 capture on the operator host: loop ran 10 frames in ~6 s at 1280x720, capture 164-211 ms, decoder accepted System.Drawing PNGs (host session, not a guest)
- [x] Runtime type-check (`tsc --noEmit`, larger stack) and PowerShell parse of edited scripts
- [ ] Operator: install VirtualBox and a licensed Windows guest; inside it Node 24, JACO checkout, Chrome with a persistent profile, Chrome Remote Desktop host
- [ ] In the guest: `setup-desktop-agentos.ps1 -EnableSandboxInput` reports `virtualbox-guest`; executor logs `laserVision=continuous`
- [ ] Live mission in the guest: Notepad type-text, receipt shows `visualConsequence.observed=true`, file read back, operator watches it in JACO and CRD
- [ ] CI green on the branch
