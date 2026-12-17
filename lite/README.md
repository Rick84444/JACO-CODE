# JACO Lite

The JACO IDE on your own computer, free, with your own AI models. One folder, one command.

## Install (recommended)

One command installs JACO Lite, checks the download against its SHA-256, brings its own Node.js if yours is older than 22.5, needs no administrator rights and keeps everything in one folder:

```sh
# Windows (PowerShell)
irm https://jacocode.com/install.ps1 | iex

# Linux, including the Pixel Debian VM (experimental, not physically verified)
curl -fsSL https://jacocode.com/install.sh | sh
```

Then, in any project folder: `jaco-lite`. Later:

| Command | What it does |
| --- | --- |
| `jaco-lite update` | safely stages a checked new build, including while an older launcher is running; the next launch uses it |
| `jaco-lite rollback` | goes back to the previous build |
| `jaco-lite doctor` | shows what is installed and whether it can start |
| `jaco-lite connect` | adds JACO to Claude Desktop, Claude Code and Gemini CLI on this computer (no key, backed up, safe to repeat). `--dry-run` shows what it would do |
| `jaco-lite uninstall` | removes it (your projects and `~/.jaco` are not touched) |

Where things go: `~/.local/share/jaco-lite` on Linux (`~/.jaco-lite` in Termux) and `%LOCALAPPDATA%\JACO Lite` on Windows, with the `jaco-lite` command in `~/.local/bin` (Windows: the folder is added to your user PATH, plus a Start menu entry). Options are environment variables: `JACO_LITE_HOME`, `JACO_LITE_BASE_URL`, `JACO_LITE_NO_MODIFY_PATH=1`, `JACO_LITE_NO_SHORTCUT=1`; the top of each script lists them. Read the scripts first if you like: [install.sh](https://jacocode.com/install.sh), [install.ps1](https://jacocode.com/install.ps1).

The Node.js it downloads is the official build from nodejs.org, checked against nodejs.org's `SHASUMS256.txt` over HTTPS (not against the GPG signature).

## Start from the zip

You need Node.js 22.5 or newer (`node --version`). Unzip this folder, then:

```sh
node start.mjs                 # opens the folder you ran it from
node start.mjs ~/my-project    # or a specific project folder
```

On Windows you can double-click `START.cmd`; on macOS and Linux run `./start.sh`.

### Install and start inside Pixel's Debian Terminal

The built-in Pixel Terminal is a Linux arm64 virtual machine. It is not Termux.

```sh
sudo apt update
sudo apt install -y git curl ca-certificates unzip
curl -fL https://jacocode.com/install.sh -o jaco-install.sh
JACO_LITE_PLATFORM=android sh jaco-install.sh
export PATH="$HOME/.local/bin:$PATH"
mkdir -p "$HOME/jaco-pixel-project"
cd "$HOME/jaco-pixel-project"
jaco-lite doctor
jaco-lite --no-open
```

The installer verifies the selected Android Lite archive against `latest.json`,
installs a supported Node.js arm64 build if necessary, and retains the Android
variant across later `jaco-lite update` calls. If the public download is
unavailable, do **not** pipe an unverified script into a shell: obtain the
`verified-jaco-lite` GitHub Actions artifact, verify the Android zip against
its SHA-256 file, unpack it inside the Debian VM, install Node.js >=22.5 with
`node:sqlite`, and use the packaged launcher below.

**Do not run `npm ci` or build the repository on the phone to update the GUI.** The verified
Android package includes the compiled client and server. `jaco-lite doctor` identifies the active
source commit; `jaco-lite update` downloads the published archive and preserves rollback.
If an existing installation reports `kind: universal`, re-run the Android installer command above
once to migrate it. A main revision is published only after the Linux, actual ARM64 installer,
and Windows smoke gates pass. A failed or superseded release must not replace the public download.

The URL printed after successful startup is **VM-local**. Open the exact address
in Pixel Chrome only if the phone's localhost forwarding has been verified.
JACO Lite here has independent local state and does not gain access to the
Android APK's private LiteRT model or Windows Aura's memories.

### Pixel Terminal (Android Linux, Debian VM) — primary on-phone runtime

Use the **built-in Pixel Linux Terminal**, based on Android Virtualization Framework (AVF).
It is a separate Debian VM, **not Termux** and not the Android host shell.

1. Enable the Linux development environment in Android developer options and open Terminal. Prefer the installer above; the manual ZIP path below is a fallback.
2. In Debian, install the base tools: `sudo apt update && sudo apt install -y git curl ca-certificates unzip`.
3. Install Node.js **22.5+** for Linux arm64 and check `node --version` and
   `node --experimental-sqlite -e 'require("node:sqlite")'`. Debian's packaged
   Node version might be too old; the launcher intentionally refuses unsupported versions.
4. Unpack a complete, checksum-verified **JACO Lite Android** release ZIP *inside
   Debian*. From the extracted folder:
   ```sh
   bash START-PIXEL-TERMINAL.sh --check
   bash START-PIXEL-TERMINAL.sh
   ```
5. Copy the **actual URL printed by JACO** into Pixel Chrome. The VM forwards
   localhost ports to the host browser on supported builds, but this must be
   observed on the physical Pixel. The JACO server remains bound to VM loopback.
   The VM cannot access Android app-private storage or the Android-native
   LiteRT service merely by using `127.0.0.1`.

This creates a **separate JACO Lite instance** in the Debian VM, with its own
project and local state in `~/jaco-pixel-project`. It does **not** inherit the
Windows Aura mission IDs or memory. To control the existing Windows Aura, use
JACO Link through `https://jacocode.com/link/remote.html`, with the existing
Windows host paired and the service actually deployed. The native Android APK's
on-device LiteRT model is another local inferencing option and does not require
the VM. The LiteRT service is **not** automatically reachable from the Debian VM.

**Status:** Source implementation and CI are not physical Pixel acceptance.
Verify native Node dependencies on Linux arm64, port forwarding, login/model
access, VM suspend/restart behavior and resource use before describing it as
installed or operational on a particular device.

### Legacy Android / Termux (not the intended Pixel path)

The old `START-ANDROID.sh` launcher is retained for compatibility with
existing Termux installations. The Pixel deployment uses
`START-PIXEL-TERMINAL.sh` instead.

### Mobile startup and recovery

Use `jaco-lite --port 3000 --recover --no-open` to explicitly authorize a graceful restart of an old, positively identified Linux Lite process belonging to this workspace. A healthy matching release on the requested port is reused. Lite checks the existing Continuum writer before launching children. A live unknown or foreign holder, unrelated port listener, or unsuccessful handoff is reported without force-killing processes or deleting the ledger. Stale locks remain the ledger's responsibility. Default Core port is 3000; no automatic port drift. Explicit alternative ports remain possible. Reuse/recovery is not available for unverified process identities (including non-Linux live owners).

Android Lite starts its bundled editor and shell MCP servers automatically. Existing
explicit access settings and environment overrides take precedence. Set `JACO_AURA_LEAN=1`
for lower idle overhead and on-demand tools. New Aura organizations start with scoped
development grants and autonomy level 5; saved restrictions are never overwritten.
Agent-driven policy editing is off by default. The operator retains high-impact approvals.
VS Code loopback embedding is enabled on full and Lite startup. The installed extension can attach to this runtime; it is not installed automatically.

Lite includes the existing Nova browser and CDP bridges. If Chromium/Chrome is installed and local Workplace is ready, the launcher allocates distinct loopback ports, starts a dedicated sandboxed browser profile, verifies both bridges and retries owned process failures up to three attempts. Core remains available when the browser is missing. A missing browser must still be installed by the operator/host setup (no automatic sudo). The browser launched in Pixel Debian is not Android Chrome.

In Connections → Sign-ins → GitHub, the local operator can initiate GitHub CLI's official browser sign-in and configure Git's github.com credential helper without typing terminal commands. GitHub CLI must already be installed. The existing organization authentication is required when configured; no bypass is added. GitHub CLI may fall back to its own local credential file if the OS keyring is unavailable; this is disclosed in the UI. No account, password or OAuth access token is returned to Aura.
No model is hardcoded or downloaded: choose any connected model in the IDE.
An unavailable external model is not a Core startup prerequisite.

Before reporting the IDE ready, Lite verifies its HTTP identity and the served
HTML/JavaScript entry against the installed release manifest. This does not
prove a browser rendered the UI. If startup fails, inspect
`<project>/.jaco/lite.log` and `<project>/.jaco/lite-lifecycle.jsonl`.
A child signal exit is retained, including 137 for SIGKILL; that alone does
not prove memory pressure.

### Gameboard and simulation
The `Spelplan` tab in Cognitive Live Workspace reads `/api/aura/workbench/gameboard` and shows stable numeric agent and MCP-tool IDs and, where SEER is connected, observed mission-graph forecasts. The simulation control accepts assumptions for a hypothetical tool chain; it neither invokes a tool nor claims a verified outcome. A Lite install without SEER reports `UNAVAILABLE` for the canonical strategic graph, rather than faking it; the hypothetical scenario simulator remains available. The durable revisioned exchange stores agent `OBSERVATION`, `HYPOTHESIS` and numeric `MOVE_PROPOSAL` entries with optimistic locking. Entries are self-reported, not verified and cannot invoke an executor. JACO Editor MCP exposes `gameboard_status`, `gameboard_events` and `gameboard_simulate` as read-only tools, plus the Workplace-synchronized `gameboard_publish` operation for clients that connect locally. Public ChatGPT access still requires the authenticated remote JacoEdit transport from PR #142 and its secure OAuth/Cloudflare deployment.


On Windows, first right-click `jaco-lite.zip` and select **Extract All**. Open the
extracted folder and run `START.cmd` there. Running it inside the ZIP opens only
the batch file in a temporary folder, leaving `start.mjs` and the runtime behind.

The first line it prints is the address (by default `http://127.0.0.1:3000`). Your browser opens on it.
Stop it with Ctrl+C.

## First start and connections

The browser opens JACO's Cognitive Live Workspace: one conversation with live work, code, preview and evidence. JACO starts its own local Workplace service on a free port and includes the JACO Editor MCP server; you do not install these separately. Available local models and cloud providers with credentials already saved in JACO are connected automatically. The model panel is an optional override. The optional external-editor connection guide is at `/connect.html`.

Choose Codex, Claude Code or VS Code to save the connection. Existing settings are kept with a backup. Existing JACO entries are left unchanged for review. Reload the client's MCP connections and approve the server there if requested. The guide can run a real read-only JACO Editor tool check; this does not claim the external client is connected.

The guide is always at `/connect.html` on the address printed by the launcher. Mobile/Cloud pairing uses your own installation's configured HTTPS address and the IDE's Devices view. No public address or tunnel is created automatically, and the computer must remain on. Local work does not require Cloud.

## Connect a model

JACO discovers running local models and uses credentials already configured in its environment or encrypted store. You can optionally override this from chat settings:

- **Ollama or LM Studio** running on this computer are found automatically, with the models they have.
- **A cloud provider** (DeepSeek, Groq, OpenAI, OpenRouter, Together, Mistral, Hugging Face and others):
  paste its API key and JACO works out which service it belongs to and checks it.
- **Any other OpenAI-compatible server:** enter its address.

Keys are kept in `~/.jaco` (outside your project), sealed with AES-256-GCM. The key file sits next to
them, so this protects against accidents (git, screenshots, backups of the project), not against
someone who can already read your user account. Nothing leaves your computer except the requests you
send to the provider you connected, and one public file, `jacocode.com/download/latest.json`, that Lite fetches
at start to tell you if a newer version exists (it carries nothing about you or your project, but the request
reaches our server logs like any visit). It never downloads or installs anything by itself. Turn it off with
`JACO_LITE_NO_UPDATE_CHECK=1`.

## Options

| Option | Meaning |
| --- | --- |
| `--port N` | use this port (default 3000; no silent fallback) |
| `--recover` | on Linux, gracefully hand off a verified prior Lite writer of this workspace | 
| `--no-open` | do not open the browser |
| `--check` | check this installation and print what would start |
| `--verbose` | also print the server log (it is always saved in `<project>/.jaco/lite.log`) |

## What is in the box

- `dist/` the built IDE and its server, `node_modules/` the packages it needs (nothing is downloaded
  when you start it), `start.mjs` the launcher.
- The server listens on `127.0.0.1` only. It keeps its state in `<project>/.jaco`, which has its own
  `.gitignore` so it stays out of your project's git history.

Lite includes the IDE, Aura chat, Nova, local Workplace coordination and the JACO Editor MCP server, all with your own providers. The SEER planner and a managed public Cloud connection are not part of this download.

## Give Nova a goal

Nova changes code in a project that is a git repository with at least one commit (`git init` and a first
commit if it is not; the IDE tells you when it is missing). Write the goal in the chat, choose "Mission" and press "Start mission". Use "Ask" to discuss observed work while that mission continues. Nova then:

- works on its own branch, `jaco/mission-...`, in a separate worktree. Your branch and files are not touched,
  and it never pushes or merges;
- requires the project's own tests (for example `npm test`) to pass after its last change before it reports done;
- uses whichever model you connected, local or cloud.

Autonomy defaults to level 5: verified work, typed jobs and staged MCP sources proceed within the existing contracts and budgets. Existing explicit autonomy settings are respected. Unknown results, policy stops and outgoing purchases are not automatically approved. Describe desired boundaries in the conversation; the agent must distinguish discussion from a saved, enforceable policy. Cloud
spend has no caps until you set them: turn on a daily, monthly or per-task limit in the IDE's budget panel (or in
`<project>/.jaco/continuum/economic-policy.json`); an empty field means no cap. Lite never overwrites your changes.

Licensed under the MIT License (see `LICENSE`).

### Update during operation
`jaco-lite update` downloads and verifies a new immutable build, without stopping a running launcher or deleting older build directories. The running process keeps its original code; no live module replacement or automatic restart is performed. Finish the current tool action and stop normally before launching the staged version in the same project. The runtime record `~/.jaco/lite-runtime.json` includes the running source commit and installation directory on new builds. Old installations may use a cached installer: obtain the current installer from jacocode.com once after this change is published. Old builds consume disk space and are intentionally not pruned automatically; only remove them after all launchers are stopped.

## Updates

Installed with `install.ps1` or `install.sh`, JACO Lite updates itself: it looks every six hours for a newer build whose
signature matches the publisher key, downloads it next to the running one, runs its self-check and uses it from the
next start. A build that fails the check is rolled back; `jaco-lite rollback` goes back by hand and stays.
Set `JACO_AUTO_UPDATE=0` to only be told about newer builds.
