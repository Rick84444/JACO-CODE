# JACO 0.25.6 — Windows release acceptance

Candidate scope: Windows x64 Desktop with one deliberately configured model and
one disposable Git workspace; JACO Link/ChatGPT Business is optional for a Desktop
pilot, but must pass independently before being promised. Android and managed
cloud execution are not included. Do not equate passing CI with installed readiness.

## Release gates (all mandatory for a public enterprise release)

| Gate | Required evidence |
| --- | --- |
| Supply chain | One source SHA from reviewed main through Setup receipt and installed identity. Verified Authenticode signature, signed update archive with a pinned public key, and a public fixed-name download resolving to the approved version. |
| First launch | On a clean non-admin Windows profile, an independent user downloads, installs, launches and confirms working model inference without terminal help. Offline state, missing provider and wrong computer are distinguishable. |
| First mission | In a disposable repository, run a small edit; confirm the mandate, diff, test, exact revision and verified receipt visible in Desktop. Acknowledgement is not completion. |
| Controls | Credentials stay local during entry. Demonstrate refused out-of-scope changes, revocation, provider cost limits and a discoverable stop control. No broad access by default in the pilot. |
| Failure and persistence | With SEER unavailable, show the real execution state and same ID on retries; when dispatch is uncertain, reconcile instead of re-running. Restart and confirm a new completed receipt still matches. Simulate an interrupted run and exercise upgrade and rollback with state intact. |
| ChatGPT Business (if shipped) | From a fresh ordinary workspace chat, authorize, read back the paired machine and plan, execute one approved bounded task and compare its receipt with Desktop. Test offline and revoked cases. A public OAuth challenge is not end-to-end proof. |
| Support and UX | Publish supported Windows versions, verified recovery steps, how to revoke access, what survives uninstall and where to report failures. Publish a diagnostic export without user data or secrets. Have an independent pilot record >= 8/10 after using the product with no P0 blockers; a score is not a substitute for any gate. |

Record Windows build, exact artifact hash and source SHA, model, date, tester, and
pass/fail plus evidence for each gate. Do not add tokens, project contents or
private account details to the report.

## Distribution

- Branch/PR and main CI produce candidate artifacts without replacing the public
  stable download. Publishing stable Windows now requires an explicit matching
  tag after review. Do not tag just to test.
- Stable runs require Authenticode configured in the GitHub release environment
  and an Ed25519 update key matching the pinned public key in source. Put private
  keys only in GitHub Actions secrets. Set the public key ID in
  `JACO_UPDATE_SIGNING_KEY_ID`. Never paste a private key in chat or commit it.
- Builds that have no pin (including the old baseline) must not be expected to
  auto-update. Validate a signed **manual** upgrade from that baseline and an
  automatic upgrade/rollback from an already pinned test baseline.
- After stable publishing, independently verify the public company download and
  GitHub release receipt both identify 0.25.6 and the approved source SHA.
