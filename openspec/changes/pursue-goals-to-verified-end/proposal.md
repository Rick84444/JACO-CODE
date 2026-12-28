# Pursue operator goals to a verified end

## Why
Goals on the Gameboard stop before they are done. Observed on an installed 0.25.28 (read-only inspection of its databases and logs, 2026-12-28) and traced in `main`:

1. A failed move sets the mission to NEEDS_REPLAN and nothing replans it. `retryMove` has only a manual route; board missions may not request a replan.
2. A mission stopped by its budget or by the planner is classified "wait". The single Nova lease is renewed every tick, so the whole board waits behind it. All 4 unfinished missions had stopped on `CODING_CONTRACT_DURATION_EXCEEDED`.
3. Equal moves are taken oldest first and nothing yields, so a new operator request waits behind old work.
4. The duration budget is wall clock from the first claim: sleep, restarts and queueing use it up.
5. A changed operator model leaves pinned missions parked for good (252 tick errors, 872 model errors).
6. A failed planning call is only logged. The goal is accepted but never reaches the board.
7. "Verified" means that one tool call succeeded. An answer that cites nothing is confirmed automatically, the step's objective is never checked, and a mission is VERIFIED as soon as its moves are.

## What changes
- The board gets replacement of a failed move by new subgoals, operator-request order, yielding, and a goal check before VERIFIED.
- The Nova board agent ends missions that cannot continue, and parks those that wait for the operator, instead of holding the lane.
- A goal pursuit loop in the runtime calls the existing planner (SEER) to plan, replan and check goals, with durable backoff and hard bounds.
- The duration budget counts working time.
- A board step is confirmed only when its answer cites verified receipts and an independent judge finds the objective met. When no judge is reachable, the step waits for the operator.

## Boundaries that do not change
Outgoing spend, external commitments and irreversible moves still wait for the operator, also in replacement steps. Replacement steps inherit the failed step's scope and task limits and can only add holds. An unknown outcome is never repeated: it is observed first with read-only tasks. The operator's intuition is never rewritten. A step the operator cancelled is not replanned.
