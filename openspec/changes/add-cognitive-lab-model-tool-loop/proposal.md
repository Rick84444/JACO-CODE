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
- `agents/lib/cognitive-model-client.mjs`: text-only model access through `claude`, `codex` or `gemini` CLIs
  (subscription sign-in) or the Anthropic / OpenAI-compatible HTTP APIs. No tools are given to the model.
- Seven tasks under `agents/cognitive-lab/tasks/` with reference implementations as oracle checks in tests.
- `agents/cognitive-lab/tool-loop.mjs` CLI: `run`, `inspect`, `experiment` (paired memory ablation).

No change to Aura, the planner, approvals, payments or the existing fixed-template lab. Nothing runs unless the
operator starts the CLI; spend is bounded by `--budget-usd` (when the transport reports cost) and `--max-iterations`.

Research protocol, baseline and observations: [design.md](design.md).
