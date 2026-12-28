# Design

Owners stay the same: SEER plans, `scheduledAgentBoard.mjs` owns missions and moves, `novaBoardAgent.mjs` maps Nova outcomes, `novaMissionControl.mjs` owns execution. `goalPursuit.mjs` only schedules planner calls and writes the result to the board.

| Failure | Response |
| --- | --- |
| Budget used up, planner blocked, repeated known failures, result not proven | fail the move, replan |
| Outcome unknown | deterministic: read-only observation step, then "complete only what is missing" |
| Waiting for the operator (approval, spend, pause, policy) | park, retry the reading every 2 min, other moves run |
| Newer operator request has a ready move | park the older mission between steps; it resumes when the newer one has nothing ready |
| Operator changed model more than 10 min ago | end the pinned mission and start the same step on the operator's current model |
| Nova mission cancelled by the operator | stop, wait for the operator |

Bounds: 8 replans per mission; planner calls back off 1, 2, 4, 8, 15 min; 40 attempts for outages, 5 for unusable plans. When a bound is reached the board says so and waits for the operator.

Budget: a replacement step gets its contract's normal budget, so the worst case per mission is (planned moves + 8 x 8 replacement moves) x contract budget. Automated resumes still never extend a budget.

Duration: time inside a lease counts, and a gap of at most 10 minutes between leases counts (the model is thinking). Longer gaps do not. Sessions started before this change keep the old wall-clock rule.

## Falsifiers
- A blocked old mission keeps a newer ready move from starting.
- A failed move stays FAILED while the planner answers.
- An unknown outcome is executed again before an observation.
- A replacement step has wider scope, or lacks the hold, of the step it replaces.
- A mission becomes VERIFIED with an uncited answer, a "not met" verdict or a failed goal check.

## Limits
The goal check is made by the operator's planner model, so it is not independent of the plan. When no judge can be reached, a step waits for the operator with that reason: a cited receipt shows that something was done, not that the objective was reached.
