# Tasks

- [x] Measure the default stack on the production build (`824556e`): processes, PSS, startup time.
- [ ] 1. Idle stop for built-in tool servers (PR #670), merged with green CI.
- [ ] 2. Browser on demand: Chrome and both bridges start at the first browser call and stop when idle; tests for start-on-call, idle stop, a call during startup, and a crash.
- [ ] 3. SEER as an in-process service: export a factory from `seer.mjs`; replace the `SEER_URL` fetches in `runtime/server.ts`; keep durable state paths; test plan read, goal submit and graph repair without port 2997.
- [ ] 4. Nova executor owned by the runtime; Workplace only when coordination is enabled; mission crash-recovery tests unchanged.
- [ ] 5. A2A opt-in; Remote Bridge on the runtime MCP host.
- [ ] 6. One launcher for Lite and full JACO; remove `runtime/scripts/jaco-ctl.mjs` and `jaco-runtime-daemon.ts` after their callers move.
- [ ] 7. Measure Lite from installer to connected computer on a clean Windows account; fix what exceeds 180 s.
- [ ] Audit approval prompts: list every prompt, merge prompts that guard the same consequence.
- [ ] Re-measure the reference stack and the operator's installed runtime; record both.
