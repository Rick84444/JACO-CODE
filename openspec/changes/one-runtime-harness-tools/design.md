# Design notes

## Order
Steps are ordered by measured memory saved per unit of risk. Steps 1 and 2 change no ownership, only when a process runs. Steps 3 and 4 move process boundaries and need the existing mission crash-recovery and Gameboard tests to stay green unchanged.

## Idle state
`IDLE` is a reported state, not a new store. A component in `IDLE` was verified when it last started; its tool list is the one it advertised then. A crash is `FAILED` with no tools, as before, so stale descriptors never look ready.

## SEER in-process
`gateway/src/seer.mjs` builds an HTTP server at import time. The change splits it into a factory that returns its handlers and a thin launcher that binds them to a port. The runtime mounts the factory directly. The durable paths (`SEER_STATE_DIR`, the cortex memory directory) do not move, so an upgrade keeps the existing graphs.

## Coordination
This work lands after the 0.25.6 release candidate (#662, #663). IDE surface cleanup (#667, #668) and the Gameboard strategy tree (#669) touch the GUI, not process ownership; no file overlap is expected except `runtime/server.ts`, which each step rebases on.
