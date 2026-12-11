# Design

Base: `ab5a02c1a426b04eec0d4901f4472a5fe5580be1`. Render service `jaco-cloud-relay-validation` reports the same hostname as the repository Blueprint. Replace the stale validation hostname in the existing host allowlist and README. No wildcard, alternate relay, redirect, ticket migration or new runtime. Existing validation-origin tickets require explicit re-pairing. Falsifier: the canonical origin is rejected, an obsolete/lookalike origin is accepted, or a saved ticket from another origin is accepted. Rollback: revert the change before any rollout; leave live configuration untouched.
