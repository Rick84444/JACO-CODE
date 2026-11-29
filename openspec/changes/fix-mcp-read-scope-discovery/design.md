# Design

Baseline: `55ecd464cfb3bc07abf29b857eb010c1b7559ede`. The canonical resource server remains `cloud/control/oauth-mcp.mjs`; JACO Link remains the transport. MCP authorization (https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) prioritizes challenge scope over metadata. Change the default challenge scope to `jaco.read`, rather than deleting supported scopes from metadata or changing authorization policy. A goal step-up remains explicit. No upstream code is imported. Risk: clients may ignore the scope; live consent must still be inspected. Rollback: revert the change. Falsifier: a missing/invalid-token challenge does not name exactly the read scope, or unauthorized requests reach the host.

## ChatGPT tool descriptors
Explicit OAuth security schemes declare read on status/identity and read plus goal on goal submission; mirror in `_meta` for client compatibility. Existing HTTP challenge and all server-side gates remain authoritative. Source: https://developers.openai.com/plugins/build/auth . Tool-level reauthorization UI is not claimed by this metadata alone.
