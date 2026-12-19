# Scheduled agent orchestration

A schedule decides **when** an agent may make a move. The persisted mission graph and its
strategic board decide **which** move. Agents can be temporary; the mission, its evidence and
handoffs are durable in SEER's SQLite store.

Owner: `gateway/src/agent-assignment.mjs`, layered on `gateway/src/seer-mission-graph.mjs`
(no second planner or mission store).

## Activation

`POST /cortex/agents/activate` with `{ "agent": "Claude", "trigger": "scheduled", "run_id": "...", "capabilities": [] }`

The agent receives a `jaco.agent-blueprint/v1` contract. `assignment.mode` is one of:

| mode | meaning |
| --- | --- |
| `resume` | the agent's own live lease; token is rotated |
| `takeover` | an interrupted lease from another agent, with its handoff |
| `next_move` | the highest-ranked executable move, atomically reserved |
| `idle` | nothing executable (`NO_EXECUTABLE_MOVE` / `ALL_MOVES_TAKEN`) |

The blueprint carries the node objective, `next_move`, verified dependency evidence as
`memory_refs`, `acceptance` (from `contract.acceptance`), the lease, and other active agents.
Nodes with `contract.required_capabilities` are offered only to agents that declare them.

## Lease lifecycle

`POST /cortex/agents/assignments/:id/{heartbeat|release|submit|fail}` with `{ "token": ... }`.

- `heartbeat` renews the lease and merges a handoff (`summary`, `next_step`, `done`, `remaining`, `rejected_hypotheses`, `memory_refs`).
- `release` ends the run early; the node stays reserved for the next agent with the handoff.
- `submit` requires `verified: true` and `evidence_refs` (the graph's verification gate) and unlocks dependents.
- `fail` marks the node failed and sends the graph to replanning.

A lease that is not renewed becomes `INTERRUPTED`; its old token is fenced. If no agent takes it
over within `2 × lease` it becomes `ABANDONED` and the node returns to `READY`, so SEER's own
autonomy loop or another agent can continue, and the governor's work slot is never held forever.
SEER runs this sweep on its reconcile timer. Lease length: `JACO_AGENT_LEASE_SECONDS` (default 1800).

`GET /cortex/agents/assignments[?state=ACTIVE]` lists assignments (tokens are never returned).
