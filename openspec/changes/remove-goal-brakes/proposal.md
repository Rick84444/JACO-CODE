# Remove the brakes that hide or stop goals

## Why
Read-only inspection of an installed 0.25.30/0.25.31 (2026-12-29) showed goals waiting for days without a visible reason:

1. `JACO_NOVA_BOARD_TICK_MS=0` in the local environment file switched the board agent off. The Gameboard only said that goals were waiting.
2. Three parked steps closed the lane for every other goal. Three steps parked since 26 December held all ready goals.
3. A word filter on the goal text took automatic resume and completion away from any goal that mentions payment. It matched 35 of 124 missions; none of them had a recorded spend approval.
4. The chat handed missions over only after a setting was turned on, turned that setting off after one failure, and refused new messages while a mission was being registered.

## What changes
- The tick setting changes the pace only. Work is held back by pausing a goal on the Gameboard, where it shows.
- Parked steps no longer limit how many other goals may start. They are still resumed on their own timers.
- Automatic resume and completion are withheld when the goal orders a payment ("pay the invoice"), not when it mentions one.
- A multi-step instruction goes to the background by default. "Chat only" applies to one message. Conversation continues while a mission is registered.

## Boundaries that do not change
Payments are still stopped at the action by `spendGuard.mjs` and `operator-action-guard.mjs`. Financial, external and irreversible moves stay HELD. An unknown outcome is never repeated. Mission budgets, goal pause and cancel stay.

## Risk
During a provider outage every ready goal may start and park, one attempt each, then retry with the existing backoff of 2 to 15 minutes.
