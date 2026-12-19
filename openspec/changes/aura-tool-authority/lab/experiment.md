# Cognitive Lab experiment: dispatch admission

Status: exploratory research. This is a pure decision prototype, not an installed runtime capability and not proof of atomicity or production recovery.

## Question and hypotheses

Can an admission decision distinguish a pending or unknown outcome from a safe start while retaining the operator goal? H1 uses a held mission and requires an atomic compare-and-authorize operation. H0 is that the current create-then-bind sequence is sufficient. The decision rule is that no uncertain effect is repeated, no stale or unbound mission is authorized, and only a verified observation is reported as done. This experiment evaluates a bounded decision model, not end-to-end availability or performance.

## Method and observations

- Source under review: `b55d639aa4b29a18937ebf5d46174eb864779f00`. Node `v24.11.0`, Windows.
- JACO Cognitive Lab `tool-loop.mjs`, `codex-cli`, model returned as null, at most three repair iterations per run. CLI summary reported zero USD but did not provide a model cost receipt. Do not interpret that as verified zero cost.
- First review accepted 12/12 cases. Additional contradictory-state cases reduced it to 12/14. A model repair passed 14/14. A further verification requirement reduced that result to 14/16; a further model repair passed 16/16.
- Negative controls against the final reviewer: always-authorize passed 1/16 and was rejected; always-hold passed 11/16 and was rejected. The tests and oracle were authored for this experiment and are not independent peer review.
- Final task SHA-256 `33eba87fa1263975bea09b4a62c2064cbf7fea9e08c8332fe36d19f281b8b01d`, reviewer SHA-256 `8392103ce63c8c66ff975b49df2a343f82506e22e227ccb822250b4387fa55ec`, generated candidate SHA-256 `b5cea20d95eace18da27d9b6b6347d0f0c3c280e3bf62dd3f878efdf03d6a1df`.
- The current implementation was separately probed with a temporary graph and mission database. When the graph became uncertain during mission creation, the graph remained UNKNOWN while the created mission was ACTIVE. No external action was executed. This is a falsifier for claiming the race solved.

## Reproduction

Run `node openspec/changes/aura-tool-authority/lab/race-probe.mjs` for the current-code race probe. The snapshot `dispatch-fence/candidate.mjs` is research material and is not imported by runtime. To run the lab again, use `node agents/cognitive-lab/tool-loop.mjs run --task dispatch-fence --tasks-dir openspec/changes/aura-tool-authority/lab --state <new-empty-directory> --provider codex-cli --max-iterations 3 --budget-usd 0.5`. Model output and external model availability can vary. The lab Node permission restrictions are not a complete isolation boundary.

## Consequence

The existing graph and mission use separate SQLite owners. A pure decision function cannot commit both atomically. Before release, design and test a durable admission fence that prevents an unbound mission from starting, preserves already-running Nova work and the operator's stop control, and reconciles unknown outcomes without replay. Verify concurrent workers, process termination at each handoff, restart, original intuition, actual side effects and model substitution using real runtime evidence. Keep the candidate in the lab until those conditions are demonstrated.

Hashes above are of the observed Windows working-file bytes. Git line-ending conversion may alter bytes on another checkout, so verify the checkout hashes before comparing them to this run.
