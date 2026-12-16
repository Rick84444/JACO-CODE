# Acceptance tasks and evidence

- [x] Inspect the existing Link, Termux, Android HandsOff and AVF source on main.
- [ ] Add Android identity/capability advertisement and a typed battery read through the existing authenticated device path.
- [ ] Add negative tests for wrong account/device, missing permission, offline target, revoked grant and unknown outcome without retry.
- [ ] On physical Android, verify battery read, denied read after revocation, and identical Gameboard receipt from Link and Android. Save build/version and receipt ID.
- [ ] Exercise scoped JACO Shell with Git status, a disposable workspace file, exit code and SHA-256 read-back; verify interruption never duplicates the action.
- [ ] Exercise Android HandsOff on JACO's controlled demo app with explicit local enablement, semantic result, stop and revocation tests.
- [ ] Exercise the same shell job on an approved isolated cloud worker with Android and Windows offline; verify target and durable receipt after reconnecting.
- [ ] Confirm desktop and AVF compatibility and run required CI on the exact candidate SHA. Report CI and live proof separately.
