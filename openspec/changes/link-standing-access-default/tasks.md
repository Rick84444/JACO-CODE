## Tasks
- [x] Standing-access switch stored locally, operator page only, env override, fail closed on unreadable state (`tests/nova/link-standing-access.test.mjs`).
- [x] Tools run without a grant file under standing access; Off/Read-only still win (`tests/nova/link-exec.test.mjs`).
- [x] Absolute home-folder paths for file tools with secrets, `.git`, JACO state and protected roots refused.
- [x] Binary files described by the runtime and passed on by the gateway (`tests/nova/account-mcp-gateway.test.mjs`, negative control: the test fails without the gateway branch).
- [x] Chat-facing texts and `docs/JACO_CHAT_HARNESS_CHATGPT.md` match the code.
- [ ] Verified on a live Windows computer through the chat connector.
