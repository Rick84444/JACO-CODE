# Tasks

- [x] `sharedMemory.forAgent` with bounds; unit test.
- [x] Mission preflight context carries `sharedMemory`; planner prompt section marked untrusted; tests.
- [x] Tool workshop passes memory hints to the loop (journal records hash and count); tests.
- [x] Finished workshop job writes result and accepted lessons to shared memory; tests.
- [x] Docs (Chat Harness doc) and regression suites.
- [ ] Target host: a chat's decision on a goal visible in a real Aura mission's prompt and in a workshop job.

Observed 2026-12-17 (Linux, claude-cli haiku, real workshop job token-bucket): a chat decision on goal `graph-e2e` reached the job (hintsOffered 1, hash in the journal); the job was ACCEPTED at attempt 1 (0.0017 USD) and wrote its result to the goal's memory; `contextPacketIntro` showed both entries under the untrusted shared-memory section. No lessons were written because the first attempt passed (lessons come only from a failure-to-pass trajectory); the lesson path is covered by `tests/nova/tool-workshop.test.mjs`. Not observed: a real Aura mission on an installed runtime.
