## Boundary
The caller must be a trusted local adapter and must pass authenticated identifiers and a resolver backed by existing operator approval. Client payloads may supply only a request ID and text; they cannot name a path or supply a capability. A standing scope may allow this create-only action, but absence, expiry, revocation or mismatch blocks access. Source deployments do not grant any authority by default.

## Evidence
Store a pending journal entry durably before file publication; use a fixed directory under dedicated operator-controlled state, deterministic hashed names, and atomically publish a new file without overwriting. Read back the entire file independently before emitting VERIFIED. If a durable action is pending after interruption, return UNKNOWN and never retry it automatically. Replay returns the same receipt only for the same authenticated scope and input. Never log text or raw filesystem paths.

## Acceptance limits
An isolated Windows file test proves only local execution. Link/Web/Chat must later prove signed mandate resolution, revocation, scope isolation and the same receipt from a second authorized chat; no generic command runner is planned by this change.
