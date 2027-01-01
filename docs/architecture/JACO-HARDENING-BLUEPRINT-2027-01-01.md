# JACO hardening blueprint — 2027-01-01

## Scope and evidence
Baseline: `main` at `1028057f29edb9abae6a4d2b4d9960e7a02d9efb`. This is a staged, evidence-first improvement program. **Aura remains the single canonical root agent and mission owner**; SEER and Nova are tools/services. Reuse existing code and preserve device-local patches. No automatic release on the strength of CI alone.

Statuses: TODO / IN PROGRESS / VERIFIED-CI / VERIFIED-HOST / BLOCKED. Every claim needs a GitHub run or device receipt linked to an exact SHA.

## 1. P0 — Remote security and transport integrity (IN PROGRESS)
**Files:** `runtime/src/server/a2a/router.ts`, `runtime/scripts/verify_a2a_hardening.ts`, `runtime/src/server/connected/jacoLinkHost.mjs`, `site/jacocode.com/link-protocol.mjs`, `runtime/src/server/autonomy/ownerChatConsent.mjs`.
**Changes:** (a) Bound replay nonce state while refusing duplicate or overflowed requests; keep compatibility for legacy peers until a versioned protocol rollout. (b) Validate authorization against account, device, selected native window and origin on every action. (c) Treat stale responses and disconnect outcome as UNKNOWN, never auto-replay a mutation.
**Tests:** direct nonce cache duplicate/capacity/expiry cases, authenticated HTTP success and replay rejection; negative auth, revocation, expired window, navigation, reconnect and stale response tests.
**Done:** tests pass on exact PR SHA; no unbounded nonce growth; no unauthorized action after revoke or window change; end-to-end owner-approved Eyes & Hands with a real host receipt.

## 2. P0 — Windows release and publishing (TODO)
**Files:** `.github/workflows/jaco-windows-release.yml`, `windows/product/version.json`, `tests/nova/github-release-status.test.mjs`, updater code in `runtime/src/server/updates/`.
**Evidence:** v0.25.32 build/silent install succeeded, but publish action failed with `target_commitish cannot be changed when release is immutable` (Actions run 52810048485). Release assets were absent at audit time.
**Changes:** separate immutable-release discovery from creation and asset publication; refuse retargeting existing immutable tags; use a new version/tag when immutable metadata conflicts; require artifact digest and signature proofs. Never weaken signature gates to force publication.
**Tests:** simulated immutable-release API responses, successful new-version publication, repeat/retry idempotency, actual Windows install/reinstall/uninstall.
**Done:** a new release has verified assets, signatures, SHA-256 manifest, matching source commit, and clean installation/startup on a real Windows target.

## 3. P1 — Single Aura runtime (TODO)
**Files:** `runtime/server.ts`, `runtime/src/auraEngine.ts`, `runtime/src/server/connected/novaMissionControl.mjs`, `runtime/src/server/connected/durableMissionBus.mjs`, `agents/lib/agent-loop.mjs`, `agents/lib/local-stack.mjs`.
**Changes:** map actual call graph, mission ownership, providers and legacy entrypoints. Consolidate orchestration behind existing Aura interfaces; keep SEER/Nova functionality as subordinate services and compatibility aliases. Extract independently testable modules, not a broad rewrite.
**Tests:** one mission ID across all UI surfaces, single durable owner after concurrent claims and restart, provider selection persists without hardcoding.
**Done:** no competing root scheduler; existing functional interfaces and mission receipts remain compatible.

## 4. P1 — Recovery and provider failover (TODO)
**Files:** `runtime/src/server/connected/durableMissionBus.mjs`, `runtime/src/server/connected/goalPursuit.mjs`, `agents/lib/aura-reserves.mjs`, `runtime/src/server/connected/jacoLinkHost.mjs`.
**Changes:** durable checkpoints and leases, explicit pause/retry/unknown results, bounded provider failover respecting local-only constraints, no duplicate side effects.
**Tests:** kill process during mission, drop websocket, interrupt selected provider, restart on same/different client, inspect ledger and output checksum.
**Done:** mission resumes at the last committed checkpoint and produces one verified completion without duplicated actions.

## 5. P1 — Coverage and Cognitive Lab evidence (TODO)
**Files:** `agents/lib/cognitive-lab.mjs`, `agents/lib/cognitive-library.mjs`, `agents/cognitive-lab/autonomous-cycles/cycle-runtime.mjs`, `.github/workflows/required-ci.yml`.
**Changes:** instrument coverage with explicit thresholds for critical paths, preserve baseline and trend; compare a frozen no-memory arm with an actual learning arm where `selectLesson` participates in execution, using matched held-out tasks and token budgets.
**Tests:** isolated training/evaluation splits, failure injection, per-task correctness and token/cost measurements, reproducible seeds and confidence intervals.
**Done:** publishing is gated on declared critical-path coverage and statistically defensible improvements, without claiming progress from fixture-only or template-only successes.

## Integration and release gates
1. Separate small PRs, in the order above. Each starts from known baseline, pins the exact source SHA and includes regression tests.
2. Do not merge until required GitHub checks are green. A skipped gate is not proof of success.
3. Before deployment, verify real Windows host version and clean worktree (or preserve patches), authentication denial, mission execution, restart/recovery and signed payload. If a target is offline, report BLOCKED rather than claiming deployment.
4. Publish receipts: PR, run ID, host identity JSON, artifact digest and mission ID. Roll back to previous signed version if post-install checks fail.

## Initial milestone
Only the P0 replay-cache boundedness and its regression checks are the initial code scope. Other improvements remain open until evidenced individually.
