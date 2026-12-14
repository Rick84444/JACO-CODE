## Baseline and experiment
The existing GitHub discovery and manual per-user Setup remain available. Comparing the same candidate with both idle and busy states is required. Scoped tests use fixed clocks and generated ephemeral keys; no production signing keys or public releases are used.

## Decision
Reuse the existing release checker. The opt-in guardian watcher runs only on the Windows installed profile with a single check in flight, a 30-minute cadence, and a per-user receipt distinct from install state. Persist an exact bounded projection, not download URLs or private data. A valid update says available, not installed. An offline Windows computer simply checks when the guardian runs again.

For preparation, a separately pinned Ed25519 public key verifies exact manifest bytes before schema parsing. Require a stable Windows x64 artifact, a strictly newer version, release commit, exact SHA-256 and length, bounded lifetime and valid metadata. The first implementation verifies signed metadata and exact streamed bytes and atomically stages only the original bytes into a fixed updater-owned local directory, without running or extracting the artifact.

The future stable updater is outside the payload it replaces. It stages into a fresh user-scoped version directory, leaves live data outside it and holds an exclusive idle lease that gates new admissions. Commit a pointer atomically only after trusted health checks against the expected version and commit. If health fails, restore the previous pointer, relaunch it, and independently verify readiness before a rollback receipt is issued. Missing consent, signing trust, lease or health evidence blocks changes. Kill switch disables staging and activation while allowing necessary rollback. An already published unsigned 0.25.1 installer is not an auto-update candidate.

## Acceptance and falsifiers
Discovery must work without the GUI, be opt-in, use only the ordinary release source, and never reach execution. Signed verification must reject modified manifests, stale/downgrade candidates, unknown keys and wrong bytes. Activation acceptance needs a real standard-user VM: active job defers; idle switch succeeds; unhealthy candidate rolls back; data and pairing survive; kill switch blocks switching; delivered receipt reports exactly the observed effect.
