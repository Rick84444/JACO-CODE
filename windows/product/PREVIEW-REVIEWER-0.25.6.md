# JACO turns ChatGPT into an agentic team
## Windows preview reviewer path (0.25.6 candidate)

**Not release or deployment evidence.** JACO is a local-first agent harness.
ChatGPT connects via MCP over OAuth to your Windows computer running JACO
Desktop. JACO coordinates and executes within approved access; it does not
host the chatbot, provide model entitlements or resell model access. The chat
and model provider retain their own plan, feature and usage rules.

**One Aura, one local install, one Gameboard.** Aura plans with SEER and
executes with Nova. These are capabilities behind Aura, not separate assistants,
installations or places to start a second runtime. One installation can supervise
multiple internal processes. Diagnostics may still name the affected component.

### Setup choices and boundaries

| What you want | What to use | What you approve |
| --- | --- | --- |
| Start locally | JACO Desktop on your Windows user account | Installation; optional background startup is a separate choice. No Google account or external chat needed for this path. |
| Connect a chat yourself | In Desktop, Devices → JACO Link; pair the correct computer, then select JACO in a compatible chat and authorize | Link terms, Google sign-in for JACO, then each optional OAuth scope. Enable computer and workspace permissions separately. Don't paste passwords in chat. |
| Ask Aura to guide setup | Use the same Desktop controls with Aura explaining each step | The operator still chooses the provider, approves OAuth and grants workspace access. Aura cannot approve or sign in on the operator's behalf. |
| Connect a model by API | Use the local provider/settings screen and JACO's local Vault; explicit import from the current Windows user's JACO Credential Manager entries where supported | Operator chooses provider and existing credential. No harvesting browser passwords, API keys from arbitrary files or credentials from other accounts. Keys are not returned to chats or models. |
| Use a password | Use the OS or provider's own protected sign-in screen if it offers that method | No new JACO account/password flow is provided as part of this preview. |

Known pre-release gate: current Link terms are draft and still have a legacy
broad-access acknowledgement separate from authoritative OAuth and local grants.
The hosted preview must use consistent, scoped language and receive product
sign-off before rollout; the local install must not claim to approve a remote chat.

### Available tools are not the catalog count

The MCP source defines **26 tool schemas**, including onboarding, account and
computers, plan and shared memory, comments, workspace files and hash receipts,
named commands, process inspection, activation/health, connection management,
update status and goal intake. That is not 26 permissions, 26 tools proven on
your computer or a promise to execute them. The connected app exposes its allowed
OAuth scopes, and each actual call still depends on computer identity, local grant,
mandate, runtime version and whether that computer is reachable. Base OAuth
access is status/plan; optional access is off until selected. A granted scope is
not proof a plugin can operate the machine. Disconnected tools or plans must show
a reason rather than imply an empty or successful result.

### Review on a clean Windows profile

Record the installer SHA-256, runtime source SHA, OS, timestamps, account label
(no secrets), selected model and the actual pass/fail for the following:

1. Download the approved Windows artifact and install once. Launch from Start.
   Confirm one Aura/IDE and Gameboard. Show internal planning/execution health
   only where relevant. Close and reopen the UI without starting a second runtime.
2. In an ordinary compatible ChatGPT web chat, add JACO, sign in with Google
   through OAuth and observe `jaco_account` reporting the correct computer
   online. Begin with base access and confirm no workspace read/write, shared
   memory writes or new goals are implied by that login. Inspect a disabled,
   outdated or disconnected connection and confirm the exact blocker is shown.
3. In a disposable workspace, explicitly grant reading, then the intended
   write authority and mandate. Read one fixture; approve an edit within the
   allowed scope and independently compute the same SHA-256 as the receipt.
   Try a separate harmless file outside the mandate; verify it is refused and
   unchanged. Revoke the grant and confirm it is refused again.
4. Give Aura one bounded background goal. Confirm `ACCEPTED` means received,
   not completed. Close the chat, follow the same ID in Desktop and
   `jaco_plan`, and require observed proof for completion. Verify a new receipt
   after a restart. In temporary SEER failure show the real status and no
   duplicate dispatch; a stopped/revoked/uncertain action cannot read as success.
5. Where multi-chat is advertised, connect and independently verify each named
   client before claiming support, using the same account and goal. The
   collaboration format is goal, step, owner, status, proof, blocker, next.
   Chat scheduling is supplied by the different clients where available;
   a shared plan does not itself start extra chats or prove multiple executors.
6. Confirm local project data, decisions and receipts remain on the device as
   documented, and that relayed prompts/results are disclosed to the user.
   Verify the exact data-retention claims separately rather than assume that
   nothing is stored by any external chat vendor.
