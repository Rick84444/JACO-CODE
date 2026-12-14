# Computer Health

Computer Health shows how a computer running JACO is doing and what JACO recommends for steadier, more efficient running. It exists in three places that read the same report:

| Where | What it shows |
| --- | --- |
| JACO on the computer: **Computer Health** in the left rail | Internet, memory, disk, processor, JACO Link state, the AI clients set up on this computer, recommendations, and a **Run** button for each action that exists |
| jacocode.com/link/health.html | Every computer on the account (connected or not), the same numbers from its last report, the AI clients on it, and the chats that have access |
| Chats (ChatGPT, Claude, Gemini, Muse) through the JACO MCP | `jaco_computer_health` reads the report; `jaco_suggest_health_action` proposes an action |

## What a computer reports

A small summary of numbers and short labels (`site/jacocode.com/computer-health.mjs`, schema `jaco.computer-health/v1`): computer name, platform, Node.js version, uptime, memory, disk and processor use, whether jacocode.com is reachable and how fast, JACO Link state, and which AI clients have the `jaco-editor` entry from `jaco-lite connect`. No file names, paths, process names, environment values or tokens. The worker rebuilds the report field by field, so anything else is dropped.

The computer sends it over its existing JACO Link socket when it connects and every 5 minutes. The account room keeps the latest one per computer and shows a report older than 15 minutes as stale. Revoking a computer deletes its report.

"Set up" for an AI client means its settings hold the `jaco-editor` entry. It does not mean the client is open. Web chats (ChatGPT, claude.ai) are not in the computer's list; the page shows them from the assistants that were granted access.

## Who may change anything

JACO changes nothing on its own. The only actions are the ones in `HEALTH_ACTIONS`:

- `recheck`: measure again.
- `reconnect-link`: stop and restart the connection to jacocode.com.

Everything else JACO recommends (close programs, free disk space, restart) is advice the user carries out. A chat can only add a suggestion with `jaco_suggest_health_action`; the user then sees it under Computer Health and chooses Run or Dismiss. `/api/aura/workbench/health/run` and `/dismiss` are same-origin local routes and are not on the JACO Link allowlist, so a chat or the web page cannot call them.

## Adding an action

Add it to `HEALTH_ACTIONS`, to `run()` in `computerHealth.mjs`, and attach it to a recommendation in `recommend()`. Keep it small, reversible and free of file deletion unless the user sees exactly what goes.

## Not verified

Unit tests cover the report, recommendations, the action gate, the allowlist, the host socket, the account room and the MCP tool shape. The Windows app, the real Cloudflare worker and a real chat reading the tool have not been exercised. Processor load is not available on Windows and is shown as such.
