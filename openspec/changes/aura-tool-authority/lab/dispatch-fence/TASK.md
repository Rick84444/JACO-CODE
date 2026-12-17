# Dispatch fence

Write an ES module exporting function decideDispatch(input). This is a pure, deterministic decision function for an experimental mission-dispatch protocol. The caller implements actual transactions, leases and persistence.

Input is { phase, graph, receipt }. phase is 'before_create', 'before_start' or 'recovery'. graph is { active: boolean, uncertain: boolean, revision: string }. receipt is { created: boolean, bound: boolean, revision: string|null, externalOutcome: 'none'|'unknown'|'observed' }. Return one of 'CREATE_HELD', 'AUTHORIZE_ATOMIC', 'HOLD', 'INSPECT', 'DONE'.

Before create, no mission may be created when graph is inactive or uncertain. Otherwise CREATE_HELD only when no mission exists. Created missions must never be recreated: HOLD if an existing creation has no unknown external outcome. Unknown external outcomes require INSPECT in every phase. Observed outcomes return DONE in recovery and HOLD otherwise. Before start, AUTHORIZE_ATOMIC is allowed only for a created, bound mission with matching nonempty revisions, active graph, certain outcome and no external effect. That result means the caller MUST compare the graph revision and authorize the held mission in one durable atomic operation. A pure function alone does not provide that operation. All malformed, missing or unrecognized values must return HOLD.

Consistency: a receipt cannot be bound or have an observed result unless a mission was created. Such contradictory input returns HOLD.

Receipt has a required boolean verified. An observed outcome returns DONE in recovery only when verified is true. An observed but unverified outcome requires INSPECT in every phase. No other outcome is evidence of completion.
