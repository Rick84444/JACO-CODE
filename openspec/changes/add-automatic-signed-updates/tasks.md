# Tasks

- [x] Pin the publisher key and set the Actions secret (`scripts/setup-update-key.mjs`).
- [x] Sign the Windows payload and `latest.json` in the release workflows.
- [x] Idle tracker, auto-installer in the guardian, Lite auto-update.
- [x] Unit tests; real installer, tar and launcher-script tests on Windows (`tests/nova/auto-update.test.mjs`).
- [ ] CI green on the pull request.
- [ ] Release a version with this code and observe one installed Windows product update itself to the next one.
- [ ] Observe one installed Lite stage a newer build from jacocode.com.
