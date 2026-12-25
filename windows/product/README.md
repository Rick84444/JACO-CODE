# JACO CODE for Windows

This is the canonical **full runtime** Windows product, not the portable JACO Lite ZIP.
A Windows GitHub Actions runner installs Node 24 dependencies, builds the real runtime,
assembles a production payload and compiles an Inno Setup \`JACO-Setup-X.Y.Z-win-x64.exe\`.

- Setup installs for the **current Windows user**, without an administrator prompt.
  Binaries live in `%LOCALAPPDATA%\Programs\JACO CODE`; any previous machine-wide
  `%ProgramFiles%\JACO CODE` installation is not overwritten or removed.
- Start menu and optional Desktop shortcut: **JACO CODE**.
- Setup is local by default. It requires no Link account, model provider or remote
  assistant grant. Existing installations retain their settings. Start with a model
  under **Connections → Models**. The opted-in Windows Credential Manager import
  under **Connections → API & Vault** is separate from signing in to Link with Google
  and separately authorizing an assistant through OAuth. On a new Link connection,
  authorize workspace reads only if needed; grant a write mandate or mission
  separately from **Devices → JACO Link**.
- Initial app state, private tokens, mission ledger and startup logs: \`%LOCALAPPDATA%\JACO\`.
  **Uninstall does not erase user data**. Reinstallation reuses existing settings.
- The GUI checks the GitHub Releases *stable* channel, not unmerged commits or
  the development branch. A **new signed-off Windows installer artifact** is required.
- The update announcement opens the official GitHub installer download. Installer execution
  requires the user's explicit action. Optional VirtualBox setup remains separate and can require administrator approval.
- A tag \`vX.Y.Z\` must match \`windows/product/version.json.version\` before publishing. The Windows desktop distribution version is separate from the canonical Android/Termux runtime identity.
  A checked Windows artifact and accompanying SHA256 checksum are attached to that release.
- CI cannot guarantee trust by itself: configure Authenticode signing and perform a clean
  Windows install/start/update/uninstall smoke test before calling public distribution GA.

### Local release testing
Workflow: \`.github/workflows/jaco-windows-release.yml\` (manual build, no publish).
Publishing: push a matching stable version tag on reviewed main. Code-signing remains a release gate.

### State / rollback
Installations do not delete \`%LOCALAPPDATA%\JACO\`. The installer overwrites product binaries,
so database schema migrations and rollback still require validation on a disposable test user.
Do not point the installed \`JACO_DATA_DIR\` into Program Files.

### Visible work
When Aura or a connected chat uses a tool, a PowerShell window shows what runs, what it printed and how it went, and closes when nothing runs. It only shows: typing in it runs nothing and closing it stops nothing. Set `JACO_VISIBLE_WORK=0` to turn it off.

While Aura uses the mouse and keyboard, a see-through glass keyboard at the bottom of the screen shows the keys she presses, and a pointer shows where she clicks. It shows no characters from password fields, lets your own clicks through, stores nothing and is left out of screenshots. Set `JACO_GLASS_KEYBOARD=0` to turn it off.

### Aura's computer (optional)
The installer task *Create Aura's own Windows computer* runs `aura-computer/New-AuraComputer.ps1`. It installs VirtualBox if needed, downloads the Windows 11 Enterprise evaluation ISO from Microsoft (or uses `-IsoPath`), creates a VM with an unattended install and bootstraps JACO, Chrome and the Chrome Remote Desktop host inside it. Aura then works in that VM with continuous JACO Witness. Needs about 41 GB free disk and 8 GB RAM. The only manual step is signing in to Chrome Remote Desktop inside the VM. Windows is not redistributed; the evaluation runs 90 days, after which a licensed ISO is needed.
### Local JACO plugin candidate (Windows desktop only)

The same Setup payload contains `local-mcp-plugin`. It is a local distribution of the JACO plugin, not a second runtime or a service with a listening port. In a supported local desktop testing setup, import this folder as the JACO plugin. The plugin starts the bundled Node process using the current-user install path registered by Setup (with a read-only legacy registry fallback). Only `jaco_identity` is exposed; it checks that the fixed loopback runtime reports the same source commit and version as the installed build, without sending a token or reading private configuration.

This does not silently authorize or install a ChatGPT plugin, and is not an ordinary web-chat connection. Public desktop-only MCP submission requires OpenAI eligibility, review and approval. Windows Authenticode signing is a separate release requirement.

## Background release discovery

The installed Windows guardian checks for published releases with the GUI closed. Discovery is **on by default**; opt out by setting `JACO_WINDOWS_BACKGROUND_UPDATE_CHECK=0` in the per-user JACO configuration, then restart the guardian. Local observations are read-only and cannot change the active version.

Chats connected through JACO Link see `jaco_update_status` (check now, or read the last receipt) and `jaco_update_install` in every chat. Every check and install attempt returns and persists an action receipt with the version before/after and the exact error on failure — never a silent result. Installation runs only through the signed update path: a publisher-signed manifest and payload must verify (`signedWindowsUpdate.mjs`) before anything is activated. The release workflow packages `JACO-Payload-<version>-win-x64.zip` and signs its manifest (`scripts/sign-windows-update.mjs`, Ed25519) when the `JACO_UPDATE_SIGNING_KEY` Actions secret is configured; the matching public key must be pinned in `runtime/src/server/updates/trustedUpdateKeys.mjs` in the installed build. Install then verifies the manifest against the pin before downloading, hash-verifies the payload while staging it under `%LOCALAPPDATA%\JACO\updates`, extracts it side-by-side, swaps the launcher pointer, restarts, and verifies the new runtime identity — rolling the pointer back and relaunching the previous version if it does not answer. User data is never touched. Until the owner generates the keypair, pins the public key and sets the secret, install fails closed with `UPDATE_SIGNATURE_MISSING`, downloads nothing, and points at the manual installer.
