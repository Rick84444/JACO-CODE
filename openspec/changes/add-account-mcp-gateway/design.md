# Design

## Owners
No new relay, agent or mission owner. The Worker owns sign-in and grants, `JacoLinkRoom` owns per-account state, the runtime on the user's computer owns execution and policy.

| File | Responsibility |
| --- | --- |
| `site/jacocode.com/oauth-grant-store.mjs` | grants in one account room: issue, redeem, refresh, verify, list, revoke |
| `site/jacocode.com/oauth-issuer.mjs` | metadata, client validation, consent page, token and revoke endpoints |
| `site/jacocode.com/oauth-link-transport.mjs` | one bounded RPC to the account's computer through the existing room |
| `site/jacocode.com/goal-admission.mjs` | at-most-once reservation of goals in the account room |
| `site/jacocode.com/mcp-gateway.mjs` | MCP JSON-RPC and the tool definitions |
| `site/jacocode.com/oauth-worker-adapter.mjs` | release gate and composition |
| `runtime/src/server/connected/linkConnections.mjs` | which MCP connections this computer shares, with which access, and calls through them |

`cloud/control/` (Render) keeps its own issuer until it is retired; it is not used here.

## Tokens
`<sealed>.<secret>`. `sealed` is AES-GCM over the account id and grant id, with the token kind as additional data and a key derived from `LINK_SIGNING_KEY`. It only routes; the room decides by comparing the SHA-256 of `secret` with the grant. A forged token fails before any Durable Object is touched. Access tokens last one hour. Refresh tokens rotate; the previous one stays valid for 60 seconds to survive a lost response, and using it later revokes the grant. A grant ends after 30 days without use or 90 days in total.

## Alternatives rejected
- **Global token table:** a single object for every account, and a cross-account lookup by design.
- **JWT access tokens:** revocation would need a lookup anyway.
- **One MCP tool per connected tool:** ChatGPT stores the tool list when the plugin is created, so a list that depends on which computer is on would go stale. Three fixed tools (list, read, change) stay correct, and the assistant can ask the user before every change because the change tool is marked as destructive.
- **Fetching client metadata documents:** more clients, but the Worker would fetch addresses a caller chose and the consent page would have to vouch for unknown names. The four documents and their redirect addresses are pinned instead; a vendor that changes its redirect address fails closed until the list is updated. A client can be added with a test.

## Sharing on the computer
Each connection is `off`, `read` or `full`. The choice is stored with a fingerprint of the launch definition, the interface sends the fingerprint it showed, and a server replaced under the same id is no longer shared. JACO's own servers that expose the computer (shell, files, editor, browser, credentials, JACO control) cannot be shared in any profile or under another id. A third-party local server may still reach files; the interface says so and shows the command.

Calls run as actor `agent`, so the standing mandate, switches, agent access and deny lists still decide: a share never gives an assistant more than JACO's own agents have. Full access therefore needs the server's agent access to be "write". Recognised payment tools and money-out API calls are refused whatever is shared; a tool that hides a payment behind a neutral name is not recognised, which is why full access is a choice per connection.

A change needs three things: the `jaco.write` permission on the consent page, full access on the computer, and a `requestId` reserved in the account room before dispatch. The computer answers 4xx only when nothing was sent to the server; anything else that is not a success is reported as UNKNOWN and never repeated. An error the server itself returned counts as unknown, because some servers validate after running. Request records are kept 90 days, the longest life of a grant.

A share that stops applying (server removed or replaced, agent access lowered) is ended in storage, so it does not return when the setting is changed back.

The share setting is changed only in JACO's own page. The agent's shell is stopped by `operator-action-guard`; like the logins setting, this is a guard on recognisable commands, not isolation from a hostile local process.

## Rollback
Set `MCP_ENABLED` to anything but `1`: the routes answer 503 and Link itself is unaffected. Grants stay stored but cannot be used.

## References
MCP authorization 2025-11-25; OpenAI Apps SDK authentication guide; RFC 6749, 7009, 7636, 8252, 8414, 8707, 9207, 9728.
