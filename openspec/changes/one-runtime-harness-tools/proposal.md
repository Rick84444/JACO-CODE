# One runtime: SEER and Nova as harness tools, browser and tools on demand

## Why
The operator's computer runs out of memory (DESKTOP-GBV9PUQ: 96 % of 16 GB used, 2026-12-15). JACO ships in two shapes that start different process sets, and the full shape starts many processes nobody may use.

Measured on the production build of `main` `824556e` (Linux, Node 24.24, `agents/lib/local-stack.mjs`, PSS from `/proc/<pid>/smaps_rollup`, 2026-12-17):

| Process | PSS |
|---|---|
| Dedicated Chrome for CDP (14 processes) | 1 158 MB |
| `runtime/dist/server.cjs` | 172 MB |
| `jaco-mcp-launch.mjs` + 6 built-in MCP tool servers (7 processes) | 140 MB (417 MB RSS) |
| `agents/hands-off-agent.mjs` (Nova) | 55 MB |
| `agents/nova-bridge.mjs` | 48 MB |
| `gateway/src/workplace/workplace-server.mjs` | 48 MB |
| `agents/remote-bridge.mjs` | 45 MB |
| `agents/cdp-bridge.mjs` | 44 MB |
| `gateway/src/seer-start.mjs` (SEER, child of Workplace) | 24 MB |
| **Node total** | **576 MB in 15 processes** |

Startup to READY took 11 s. `gateway/src/a2a-server.mjs` exited with code 1 at startup and has no default consumer (only `hands-off-agent.mjs` names its port in a status line).

Duplicate ownership found:
- Four launchers: `agents/lib/local-stack.mjs`, `lite/start.mjs`, `runtime/scripts/jaco-ctl.mjs`, `runtime/scripts/jaco-runtime-daemon.ts`.
- SEER is a separate HTTP server (`gateway/src/seer.mjs` listens at import) that the runtime reaches over `SEER_URL` from at least eight call sites in `runtime/server.ts`. Lite does not ship it (`fix-lite-optional-workplace`), so Lite has no planner at all.
- Nova runs as a separate process under Workplace, although `AGENTS.md` names Workplace optional multi-process coordination.

## What changes
In order, one pull request each, each with a before/after measurement:

1. **Idle tool servers stop** (PR #670): built-in stdio MCP servers unused for `JACO_MCP_IDLE_STOP_MS` (default 10 min) stop, report `IDLE` with their verified tools, and start on the next call.
2. **Browser on demand**: no Chrome, Nova bridge or CDP bridge at startup. The first browser tool call starts them through the existing `chrome-bootstrap` and supervisor; they stop after the same idle time. The browser capability is advertised as available on demand, not as attached.
3. **SEER in the runtime**: `seer.mjs` exports a service factory; the runtime loads it in-process and calls it directly. `seer-start.mjs` remains only as a compatibility launcher until no caller uses port 2997. Planning reaches chats as harness tools (`jaco_plan`, `jaco_submit_goal`, `jaco_plan_comment` already exist); no SEER-specific chat surface.
4. **Nova in the runtime**: the Nova executor runs as one worker owned by the runtime, not under Workplace. Workplace starts only when multi-process coordination is enabled.
5. **Optional sidecars opt-in**: A2A (`JACO_ENABLE_A2A=1`); Remote Bridge served by the runtime's own MCP host instead of a separate process.
6. **One launcher**: `lite/start.mjs` and `local-stack.mjs` converge on one start path; `jaco-ctl.mjs` and `jaco-runtime-daemon.ts` are removed once no caller remains.
7. **Lite in three minutes**: installer to running to computer connected in the Link, measured end to end on a clean Windows user account.

## Non-goals
- No removal of operator approval for payments, publishing, push or external mutation (`AGENTS.md`). Duplicate approval prompts are audited separately: two prompts that guard the same consequence become one.
- No new runtime, planner, mission store, tool registry or identity. SEER and Nova keep their stores and contracts; only their process boundary moves.
- No change to the JACO Link cloud or the harness protocol.

## Acceptance
- Idle default stack: at most 2 Node processes (runtime and, when enabled, Workplace), no browser process, Node PSS at most 300 MB on the reference measurement above.
- Every capability that was available before is still reachable: a tool, browser or planning call from a chat succeeds within 5 s of an idle state, with the same receipts.
- Lite and full JACO start the same process set for the same settings.

## Falsifiers
- A harness call fails or loses a receipt because its server, browser or planner was idle.
- An idle component is restarted by a background loop without a call.
- A mission or plan is lost across the move from a separate process to in-process.
- The planner reports a capability unavailable that a call would have started.
