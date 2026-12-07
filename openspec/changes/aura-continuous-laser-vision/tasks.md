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

## Packaged "Aura's computer" (path 1, operator decision 2026-12-07)
- [x] `windows/product/aura-computer/New-AuraComputer.ps1`: installs VirtualBox if missing, checks RAM/VT/disk, downloads the Windows 11 Enterprise evaluation ISO (or takes `-IsoPath`), creates the VM (VirtualBox Windows 11 profile), starts an unattended install with guest additions and reports guest progress
- [x] Guest bootstrap (`Register-AuraGuest.ps1`, `Initialize-AuraGuest.ps1`): auto sign-in, no lock/sleep, copy JACO, Node (checksum-verified) if not bundled, Chrome, CRD host, `virtualbox-guest` config, JACO autostart, `READY` state
- [x] Installer task `auracomputer` (unchecked) in `JACO.iss`
- [x] On the operator host: host preflight stops with `HOST_DISK_TOO_SMALL` (16 GB free) before creating anything; VM creation commands exercised on a throw-away VM (create, settings, disk on default SATA controller, shared folder, delete)
- [ ] Full run on a host with >= 41 GB free: Windows unattended install, guest bootstrap to `READY`, CRD sign-in
- [ ] Viewing the guest's Laser Vision stream from the host JACO window (guest runtime listens on loopback only; today the operator watches through CRD or the VirtualBox window)
