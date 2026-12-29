# Scheduled agent orchestration

A schedule decides **when** an agent may make a move. The runtime's Gameboard decides **which**
move. Agents can be temporary; missions, evidence and handoffs are durable in the runtime.

Owner: `runtime/src/server/connected/scheduledAgentBoard.mjs` (state in
`.jaco/state/agent-board.sqlite`). Ranking uses the shared strategic board
(`agents/lib/aura-strategic-board.mjs`). SEER is not involved in execution: a planner, including
SEER, may only submit missions.

## No "do nothing" gate

There is no scoring step that can choose to start nothing. Every executable move is offered.
The only hold is the operator's: a move whose contract has `consequence` `FINANCIAL`,
`EXTERNAL_COMMITMENT` or `IRREVERSIBLE`, or `external_spend > 0`, is `HELD` until the operator
approves it from the local IDE page. A risk estimate alone never holds a move.

## Missions

`POST /api/aura/gameboard/missions` with `{ title, objective, intuition?, moves: [{ key, title, objective, dependencies?, contract?, strategy? }] }`.
The DAG is validated. `contract.acceptance` and `contract.required_capabilities` are passed to agents.

- `GET /api/aura/gameboard/agent-board`: missions, ranking and assignments (tokens are never returned)
- `POST /api/aura/gameboard/missions/:id/moves/:key/approve`: operator only (same-origin page)
- `POST /api/aura/gameboard/missions/:id/moves/:key/retry`: put a failed move back, optionally with a new objective
- `POST /api/aura/gameboard/missions/:id/cancel`

## Activation

`POST /api/aura/workbench/link/agents/activate` with `{ agent, trigger: scheduled|connected|event|manual, run_id?, capabilities? }`
returns a `jaco.agent-blueprint/v1` contract. `assignment.mode` is one of:

| mode | meaning |
| --- | --- |
| `resume` | the agent's own live lease; the token is rotated |
| `takeover` | an interrupted lease from another agent, with its handoff |
| `next_move` | the highest-ranked executable move, atomically reserved |
| `idle` | `NO_EXECUTABLE_MOVE` or `WAITING_ON_OPERATOR_APPROVAL` |

## Lease lifecycle

`POST /api/aura/workbench/link/agents/assignments/:id/{heartbeat|release|submit|fail}` with `{ token, ... }`.

- `heartbeat` renews the lease and merges a handoff (`summary`, `next_step`, `done`, `remaining`, `rejected_hypotheses`, `memory_refs`).
- `release` ends the run early; the move stays reserved for the next agent, with the handoff.
- `submit` requires `verified: true` and `evidence_refs`, and unlocks dependent moves.
- `fail` marks the move failed and the mission `NEEDS_REPLAN`.

A lease that is not renewed becomes `INTERRUPTED` and its old token stops working. If no agent
takes it over within 2 × the lease, it becomes `ABANDONED` and the move returns to `READY` with
its handoff. The runtime sweeps every minute and on each activation. Lease length:
`JACO_AGENT_LEASE_SECONDS` (default 1800).

## Planner and Nova agent

SEER is a planning tool, not a runtime. It has no loop, no governor turn and no
control lease.

1. An operator goal is admitted (`submitAuraGoal`), then planned in the background
   through SEER `POST /cortex/plan {goal_id}`. It can also be planned again with
   `POST /api/aura/gameboard/goals/:id/plan`.
2. The plan (`jaco.plan/v1`) becomes a board mission with id `goal:<goalId>`.
   Moves with financial or irreversible consequences are HELD until the operator
   approves them.
3. Nova runs as the agent `computer:nova` (`runtime/src/server/connected/novaBoardAgent.mjs`).
   Each tick it activates on the board, starts a Nova mission bound to the
   assignment (`executor_ref` in the handoff) and submits only machine-verified
   evidence. An uncertain outcome fails the move and is never retried blindly.

Configuration (runtime): `JACO_AGENT_LEASE_SECONDS` sets the lease length, and
`JACO_NOVA_BOARD_TICK_MS` sets the Nova tick (default 15000). It cannot turn Nova off;
pause a goal on the Gameboard to hold its work back.
