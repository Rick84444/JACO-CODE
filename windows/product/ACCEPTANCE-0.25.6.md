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

## Integration checkpoint for Claude, Gemini and Neon

- Fold the completed Claude change into a new disposable candidate only after its exact PR head and scope are confirmed. The targeted Aura button fix can be compared on its own. Do not equate any newer draft with a handoff, or promote this test branch to main.
- Replay the first three minutes on clean Windows: one Aura, local-first entry, clear model and connection recovery, no repeated consent, clear pause and permission removal. Compare Desktop, IDE, Link and second chat using the same real receipt ID, hash and mandate after restart. Record the time to the first verified result, approval count, and idle call rate without credentials or personal data.
- For optional JACO Witness, only the explicitly approved foreground window, at most 800 × 600 and 512 KiB, goes to the pinned direct model. Prove two visual changes in order with the model (not the viewer), no fallback to another window or text-only visual work, and no new images after focus loss or stop. Pause the executor separately. External MCP model visibility remains unverified and is not included in the stream preview.
- Before signing or publishing, review Link’s idle quota cost, the distinction between reported results and proof in Link, and whether the remote approval interface matches the scoped permissions described during Setup. A reviewer must not have to guess which computer launched or why a control is disabled.
- Use test dispatch with `verify_update_key` to match the release secret to the public pin without creating a signed update. `sign_setup` separately builds a signed, unpublished Setup. Do not add a release tag during the rehearsal.

### Claude workshop follow-up (combined candidate)

- The workshop is a separate capability, not a requirement for first launch.
  Test it off/unauthorized, against an installed 0.25.5 host, and in a bounded
  approved dry run on the combined build. Confirm a repeat request does not
  spawn a second job, interrupted work comes back UNKNOWN, and two jobs for
  the same task each keep their own verified tool hash and bytes.
- Before enabling remote workshop by default, require an explicit operator
  choice for the provider and spend limit, prove stop/revoke behavior, and
  distinguish measured costs from unavailable cost metadata. A per-job requested
  budget is not proof of consent or a hard provider billing cap.
- Confirm a combined turn carries both bounded Gameboard context and the approved
  fresh image to the selected model. Images are not a grant for input or proof
  that an action succeeded; a missing frame must not cause text-only visual work.

### Product closure checks

- While Link is idle in the foreground, account presence can update but the computer receives zero quota-bearing reads. Check a plan or receipt only when opening that view or requesting a refresh. Move the account's active host while a delayed result is in flight: no result or approval from the previous host may transfer to the new host.
- A temporary Gameboard feed failure must not imply "no receipts" or "no approvals." Independently load available data, label the last confirmed snapshot, and disable actions from stale approvals. A denied 401/403 view must clear previously visible data.
- Legacy browser auto-approval preferences confer no authority. Confirm each separate out-of-mandate decision, and verify one narrowly scoped Desktop mandate still covers related approved file work without more prompts. The scoped connection acknowledgement does not create that mandate.
- Test the workshop with a scripted local model first. Keep both start and test experimental; workshop opt-in on the host is independent of the file mandate, with a second explicit opt-in for remote experiments. Check that the normal workspace still works before enabling anything. No network or provider charges are needed for the development-loop fixture.
