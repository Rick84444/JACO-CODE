# Link Work room

## Why
The desktop Gameboard shows the goal, the team, what waits for the operator, money that came in, the goal tree and
pause/resume. The web Work view (Intelligence Connected on jacocode.com) showed only a flat step list with change
direction and stop.

## What
- One bounded read on the computer, `GET /api/aura/workbench/link/overview`: live missions with pause state, team
  tasks, Stripe revenue for 30 days. No team messages, proofs or customer data.
- Link allows that read and `pause`/`resume` on a mission, beside `steer`/`cancel`.
- The Work view shows the overview, the plan as a tree from the goal, and mission controls.
- A computer without the new read keeps change direction and stop, and the page says it needs an update.

Not included: strategy change history and lessons.
