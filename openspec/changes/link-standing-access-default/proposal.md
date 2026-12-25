# Standing local access on by default for chat computer tools

## Why
Chat tools on the computer (`jaco_exec`, file write/edit, processes, named commands, activation) answered
`MANDATE_REQUIRED` unless `JACO_LINK_STANDING_ACCESS=1` was set by hand. The local page could only create file
mandates (`read`, `write`, `edit`), so `shell`, `processes`, `command` and `activate` had no reachable approval path.
The operator chose that chat may act on this computer without a separate mandate.

## What changes
- Standing local access is on unless the operator turns it off: the checkbox on the local JACO page
  (`POST /api/aura/workbench/link/workspace/standing-access`, same-origin only) or `JACO_LINK_STANDING_ACCESS=0`.
  The saved choice is read on every call; an unreadable saved choice fails closed (off).
- An explicit "Computer tools for assistants" Off or Read-only choice still wins over standing access.
- With standing access, file tools also accept absolute paths inside the operator's home folder. Secret names,
  `.git`, JACO state, protected roots, symlinks and hard links stay refused; paths outside home stay refused.
- Binary files are described (size, type, date) instead of refused, and the cloud gateway passes that description on.
- Chat-facing refusal texts no longer tell assistants to "approve a mandate in chat"; no such path exists.
- `jaco_exec` refuses code that names the operator's access-setting routes. This is a guard rail, not a boundary:
  under standing access, code runs with the rights of the user who runs JACO.

## Impact and limits
- Code: `runtime/src/server/connected/linkStandingAccess.mjs`, `linkWorkspace.mjs`, `runtime/server.ts`,
  `JacoLinkCard.tsx`, `autonomyMandate.ts`, `site/jacocode.com/mcp-gateway.mjs`.
- Security: this widens what a connected chat can do by default to what the operator's own user account can do,
  except administrator elevation. Outgoing payments stay refused or `REVIEW`.
- Not observed: a live Windows computer through the chat connector.
