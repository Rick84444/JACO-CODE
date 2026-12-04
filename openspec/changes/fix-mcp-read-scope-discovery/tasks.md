# Tasks

- [x] Inspect the existing resource-server challenge and tests.
- [ ] Implement least-privilege default challenge and regression tests.
- [ ] Run affected tests and verify exact-head CI.
- [ ] Independent review and real OAuth client acceptance; no deployment or writes authorized by this change.

- [ ] Verify explicit OAuth scheme metadata and absence of goal descriptor without both scopes/opt-in.

- [ ] Run credential-free issuer metadata preflight fixtures; verify wrong issuer, unsupported PKCE, mismatched introspection, client authentication, and sanitized failures. Real issuer compatibility remains unverified until a public endpoint is checked.
