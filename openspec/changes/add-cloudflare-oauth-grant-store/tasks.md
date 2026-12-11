# Tasks
- [x] Implement candidate transactional grant storage with bounded cleanup.
- [x] Run deterministic regression fixtures for replay, isolation, expiry, revocation and cleanup.
- [x] Verify local workerd SQLite persistence and existing issuer/MCP integration.
- [x] Implement candidate Worker and Link transport adapters and verify read-only identity against an authorized running local runtime through a fixture host.
- [ ] Independent security review and exact-head CI.
- [ ] Integrate with existing Worker/room behind a disabled release gate; verify real deployed Durable Object behavior and private-mode compatibility.
- [ ] Verify authorized native MCP client and migration/cutover; preserve private control and existing data.
