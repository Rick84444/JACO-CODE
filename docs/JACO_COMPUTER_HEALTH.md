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

Without the optional local autonomous-maintenance policy described below, Computer Health changes nothing on its own. The remotely suggestible actions are the ones in `HEALTH_ACTIONS`:

- `recheck`: measure again.
- `reconnect-link`: stop and restart the connection to jacocode.com.

Everything else JACO recommends (close programs, free disk space, restart) is advice the user carries out. A chat can only add a suggestion with `jaco_suggest_health_action`; the user then sees it under Computer Health and chooses Run or Dismiss. `/api/aura/workbench/health/run` and `/dismiss` are same-origin local routes and are not on the JACO Link allowlist, so a chat or the web page cannot call them.

## Adding an action

Add it to `HEALTH_ACTIONS`, to `run()` in `computerHealth.mjs`, and attach it to a recommendation in `recommend()`. Keep it small, reversible and free of file deletion unless the user sees exactly what goes.

## Not verified

Unit tests cover the report, recommendations, the action gate, the allowlist, the host socket, the account room and the MCP tool shape. The Windows app, the real Cloudflare worker and a real chat reading the tool have not been exercised. Processor load is not available on Windows and is shown as such.


## Cognitive Health — local autonomous maintenance

The installed Windows guardian (`agents/lib/health-guardian.mjs`) remains the only
supervisor. It already recovers owned unhealthy services using the canonical
launcher. The new maintenance extension is off by default. In Computer Health,
choose **Enable maintenance** once; pause it at any time. The local policy is
persisted in `JACO_DATA_DIR/health-maintenance/policy.json`. An explicit
`JACO_AUTONOMOUS_HEALTH=0` takes precedence; `1` is an alternative initial opt-in.
The emergency-stop latch also stops maintenance. Remote chat suggestions cannot
enable or disable this policy, and the same-origin `/health/run` guard remains.

Every 15 minutes while the installed stack is healthy, maintenance measures
memory, sampled processor load, and disk free space. It may rotate **only its
own guardian.log**, once it is at least 1 MiB and at most 32 MiB. It compresses the
bytes, verifies SHA-256 through decompression, records a receipt, then removes
the staged original only after verification. Compression with no meaningful
saving is refused. At most 20 archives are retained; none are silently purged.
An interrupted transaction leaves a `.pending` file and blocks new rotations
until recovery. The report distinguishes archive byte reduction from observed
filesystem free-space delta; concurrent activity can affect the latter.

To recover an interrupted rotation, stop the guardian using the supported
local stop procedure, preserve the pending bytes, and inspect them before
renaming or copying to a distinct recovery log. Never replace a live log.

To restore a verified archive from a local terminal, set `JACO_DATA_DIR` to the
canonical installed data directory, then run with the bundled Node executable:

```powershell
node agents/lib/health-maintenance.mjs --restore <archive-id>
```

The command creates a new `guardian.restored.<archive-id>.log` in the startup
logs directory, verifies its SHA-256, preserves the archive, and refuses to
overwrite anything. The ID is shown in Computer Health.

The guardian now records proof of process exit after the existing owned-Core
termination request; an inaccessible PID or unconfirmed exit is not proof. It never force-kills
unrelated processes or replays unknown work. Process restart is not rollback of
in-memory data. An old-looking process is not sufficient proof of orphanhood.

A fixed, read-only public GitHub search for JACO performance PRs runs at most
daily; titles and links are **unverified candidates**, not commands or patches.
The search never sends device telemetry and never automatically runs third-party
code. Local detailed receipts are in `JACO_DATA_DIR/health-maintenance/status.json`;
only the bounded summary is included in Computer Health.

This first increment does not delete personal files, arbitrary external cache
directories, old project folders, installer rollback packages, or unowned
processes. Broader cache eviction needs an independently verified backup
destination and explicit cache ownership rules. GitHub candidate benchmarking
and automatic promotion to Knowledge Objects are not implemented here.

Verification: the new regression suite uses real temporary filesystem I/O,
hash/restore checks, simulated network responses, policy and process-exit checks.
The installed Windows end-to-end guardian and full release build must pass the
normal CI and device acceptance before this feature is described as live.

### Additional coverage

With local maintenance enabled and less than 15% free on the data volume,
the guardian samples npm's default Windows content-v2 cache. One SHA-512
validated blob aged 30 days or more (256 KiB to 32 MiB) can be compressed
in place with NTFS per healthy cycle. A receipt named npm-<hash>.receipt
precedes compression. Check status.json for the outcome. UNKNOWN requires
inspection. To undo, use node agents/lib/health-maintenance.mjs --restore-cache
followed by the 128-character hash in the same profile with JACO_DATA_DIR set.
A compression flag alone does not measure saved disk space.

Separately, the input bridge releases its own idle PowerShell worker after
ten minutes with no queued or pending commands. EOF requests a clean exit.
New work starts another worker after confirmed exit. No unrelated PID is targeted.
GitHub Actions runs regression tests on PRs and a health serialization benchmark
on PR titles containing perf. No downloaded PR code runs on the user's computer.
