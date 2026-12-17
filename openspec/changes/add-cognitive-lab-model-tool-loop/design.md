# Design and research protocol

## Question

Does a test-feedback loop with verified, cross-task lessons let a general model produce and maintain tools that pass
an independent hidden review, and do lessons reduce iterations on later tasks?

- H0 (loop): a single model attempt passes the hidden review as often as the loop does.
- H0 (memory): with matched tasks, order and model, iterations to acceptance do not differ with and without lessons.
- Falsifiers: an accepted tool that fails its reference-backed review; a lesson offered without a promoted,
  journal-backed tool; a candidate that writes files or starts processes during review.

## Oracle and controls

Each task's `review.mjs` is written independently of any candidate. Tests check that every review accepts a
hand-written reference (`tests/cognitive-lab/fixtures/tool-loop/`) and rejects an empty module (negative control),
and that a candidate trying to write a file is rejected without the write happening.

## Trust boundaries

The developer model only returns text. A static policy rejects forbidden imports and `process.env` before running;
the Node permission model enforces no writes, processes or workers. Network access and reading the task folder are
not blocked: this guards against model mistakes, not a hostile model. A promoted tool grants no permissions.
The journal reuses the hash-chained Cognitive Cycle format; a hash chain is not a signature.

## Observations (2026-12-17, Linux, Node 22.23, claude-cli with model alias `haiku`)

Exploratory, n = 1 per task, not a statistical result.

| Run | Result | Model calls | Reported cost |
| --- | --- | --- | --- |
| csv-parse, http-retry, lru-ttl, token-bucket | each accepted at iteration 1 | 4 | 0.0095 USD |
| json-patch, cron-next, expr-eval | each accepted at iteration 1 | 3 | 0.0176 USD |
| csv-parse with added requirements (comment, skipEmptyLines) starting from the promoted tool | promoted tool 16/19 at iteration 0, repaired by the model to 19/19 at iteration 1, 3 lessons recorded | 2 | 0.0041 USD |

Negative result: on all seven fixed tasks the model passed at the first attempt, so H0 (loop) is not rejected for
fresh, well-specified tasks and the memory ablation would have no iterations to reduce; it was not run. The loop
did real work when requirements changed. Multi-iteration repair within one task was exercised only with the scripted
client in tests. Codex and Gemini transports were checked only against stand-in executables, not real accounts.

### Calibration on hard tasks (2026-12-17, claude-cli, `--no-memory`, max 8 iterations, n = 1 per cell)

Exploratory. Hidden reviews use the host engine (RegExp, strict-mode JS) or an LCS-DP minimality check as oracle;
native wrappers fail only the source rule and a naive O(NM) diff fails the performance case (5426 ms vs 2000 ms).

| Task (cases) | Haiku: attempts, first attempt, cost, time | Sonnet: attempts, first attempt, cost, time |
| --- | --- | --- |
| regex-engine (13) | 2, 12/13, 0.0237 USD, 158 s | 1, 13/13, 0.1198 USD, 69 s |
| js-interpreter (13) | 2, 12/13, 0.0693 USD, 479 s | 1, 13/13, 0.2996 USD, 190 s |
| line-diff (9) | 1, 9/9, 0.0036 USD, 30 s | 1, 9/9, 0.0330 USD, 19 s |
| Total | all accepted, 0.0966 USD | all accepted, 0.4524 USD |

The hidden-test feedback loop did real repair work for Haiku on the two hardest tasks (one failing case each, fixed
at attempt 2); Sonnet needed no repair at about 4.7 times the reported cost. One run per cell: this does not
estimate success rates.

Workshop end-to-end (real child process, Haiku, token-bucket, max 3 iterations): RUNNING, duplicate requestId
refused, 8/9 at attempt 1, 9/9 accepted at attempt 2, 3 lessons, 0.0046 USD; the accepted tool code was returned by
`status`, and a chat-style `test` of a wrong module returned 0/9 with case names and errors.

Reproduce: `node agents/cognitive-lab/tool-loop.mjs run --task regex-engine,js-interpreter,line-diff --provider claude-cli --model haiku --max-iterations 8 --budget-usd 1 --no-memory --state <dir>`.

Reproduce: `node agents/cognitive-lab/tool-loop.mjs run --all --provider claude-cli --model haiku --budget-usd 0.5`.
