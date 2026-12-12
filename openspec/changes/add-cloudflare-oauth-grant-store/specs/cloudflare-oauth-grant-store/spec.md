## ADDED Requirements
### Requirement: Durable tenant-bound OAuth grant storage
The existing native OAuth grant-store interface SHALL have a Cloudflare-compatible transactional implementation. Consent and code redemption SHALL be single-use; token validity SHALL be bounded by session expiry and revocation. No raw code or bearer credential SHALL be persisted by this adapter.

#### Scenario: Concurrent redemption
- **WHEN** two requests redeem the same valid authorization code
- **THEN** at most one transaction issues an access token.

#### Scenario: Tenant, expiry and restart boundaries
- **WHEN** another tenant, wrong verifier, expired or revoked grant is presented, including after reconstruction of the store
- **THEN** no authority is returned.

#### Scenario: Bounded cleanup
- **WHEN** cleanup runs
- **THEN** it removes only expired grants and their indexes, within an explicit limit, and preserves live grants and consumed consent until its expiry.
