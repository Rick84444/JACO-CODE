## Why
A paired JACO account needs a first-party read path that does not depend on a shared external MCP tool, and does not grant remote shell or broad filesystem capability.

## Scope
Provide four typed local handlers. This slice does not expose a route, authorize a caller, start an agent, issue a receipt, or change installed software. The existing Link boundary owns routing, per-device permission and receipts.