## Why
A guest can report a verified session before granting any desktop actions. The existing HandsOffAgent owns the native session check; no new execution service or tool registry is needed.

## Scope
Prepare a local, default-off read-only boundary for the single existing session check. No remote route, guest activation, screenshots, tool writes, shell, or automatic fallback.