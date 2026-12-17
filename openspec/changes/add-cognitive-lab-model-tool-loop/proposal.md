# Model-driven tool loop in the Cognitive Lab

## Why

The Cognitive Lab proves its review and promotion machinery with two fixed templates; no model writes code
(`languageModelUsed: false`). The operator asked for real loops: a real model writes tools, an independent reviewer
tests them, failures go back to the model, and verified results improve later work.

## What changes

- `agents/lib/cognitive-tool-loop.mjs`: propose → hidden review → feedback → repair loop with iteration, stall and
  spend limits; promotion only with accepted review evidence; lessons from failure-to-pass trajectories, offered as
  untrusted hints to other tasks; re-verification and repair of a promoted tool when its tests change.
- `agents/cognitive-lab/sandbox-review.mjs`: reviewer that runs a task's hidden cases against a candidate in a Node
  permission-model child process (no file writes, processes or workers; minimal environment).
- `agents/lib/cognitive-model-client.mjs`: a thin adapter over the runtime's canonical subscription CLI brains
  (`runtime/src/server/connected/cliBrains.mjs`: `claude`, `codex`, `gemini`). No second provider registry and no
  metered API keys; no tools are given to the model. `cliBrains.complete` gains a bounded `timeoutMs` and reports
  `costUsd` when the CLI does (Claude).
- Ten tasks under `agents/cognitive-lab/tasks/`, three of them hard calibration tasks (regex-engine, js-interpreter,
  line-diff) checked against the host engine or an LCS oracle; reference implementations are oracle checks in tests.
- Review runs asynchronously with a whole-review timeout, so a hanging candidate is a failed review, not a stuck loop.
- `runtime/src/server/connected/toolWorkshop.mjs`: the runtime owner of development jobs (one at a time, idempotent
  per requestId, durable, UNKNOWN after a restart and never restarted) and of sandbox test runs for a chat's own code.
  Routes `.../link/develop/{start,test,status}` (gated by "Computer tools for assistants") and same-origin
  `/api/aura/workbench/develop*` for the Gameboard. A finished job with a goalId is posted as a Gameboard comment and
  in the activity log.
- Chat Harness tools `jaco_develop_status`, `jaco_develop_test`, `jaco_develop_start` (relay allowlist extended;
  runtime 0.25.6 or newer). A chat can develop a tool itself against hidden tests, or hand the job to the computer's
  model.
- Gameboard goal card: a tool-workshop panel to start a job for that goal and see its jobs.
- `agents/cognitive-lab/tool-loop.mjs` CLI: `run`, `inspect`, `experiment` (paired memory ablation).

No change to the planner, approvals, payments or the existing fixed-template lab. Developing repository code
("parts of the system") is out of scope here: it stays with `coding-contract`/`coding-workspace` through Aura goals.
Nothing runs unless the operator or a permitted chat starts a job; spend is bounded by `--budget-usd` (when the transport reports cost) and `--max-iterations`.

Research protocol, baseline and observations: [design.md](design.md).
