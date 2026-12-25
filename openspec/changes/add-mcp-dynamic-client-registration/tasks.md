# Tasks

- [x] Metadata advertises `registration_endpoint` (observed: test `dynamic registration (RFC 7591)…`, 30/30 pass in `tests/nova/account-mcp-gateway.test.mjs`)
- [x] `POST /oauth/register`, sealed stateless client ids, pinned addresses only (same test)
- [x] A registered client completes authorize, consent and token (same test)
- [ ] Deployed to jacocode.com and `registration_endpoint` seen live
- [ ] A real ChatGPT connector completes sign-in against the deployed Worker
