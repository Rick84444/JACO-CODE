# Intuition-centered cognition: implementation slice 1

Aura remains the sole operator agent; the canonical mission graph owns operator intent and lifecycle. The existing Continuum CognitiveKernel, KnowledgeStore, event ledger, and CognitiveContinuityRuntime remain the canonical owners of their respective state. This change adds a local index over Memory Store V2 and orientation in the existing model Context Packet, not a second scheduler or database.

- Gateway dispatch preserves the canonical intuition ID and original statement in the mission parent; the runtime carries it into the bounded Context Packet. Missing original statements are explicit nulls.
- Cognitive Library indexes typed memory references, keys, keywords and Swedish/English aliases. Many-to-many links resolve recurring subgoals to multiple roots. It records source references and versioned observed intuition events, not executable goals.
- Existing action/error/code memory writes index local tags. No raw conversation is copied. The index is not encrypted; never write private text, private source paths or credentials into it. Private entries are excluded from recall and keywords are not indexed. No remote endpoint or provider disclosure added.
- The local facade exposes recordIntuition, indexMemory, recall and history. Callers must supply canonical source IDs and lifecycle events; the index cannot activate, stop or revise a goal. It does not infer a root from similarity alone.
- Existing policy and evidence checks remain unchanged. No model output is verification.

Not yet wired: automatic canonical lifecycle-event ingestion; attaching existing action logs to their active intuition; retrieval from the index in chat or model context; semantic/vector and graph ranking; consolidation and provenance-aware conversation compression; authenticated ChatGPT bridge integration; GUI and real Windows deployment. These are explicit follow-up gates, not shipped capabilities.

Focused tests: node --test tests/nova/intuition-cognitive-library.test.mjs (Node 24). Run npm test and runtime server build before merging. Compare baseline vs new on goal drift, recall precision, privacy isolation, token cost and restart recovery.

## Slice 2: runtime chat preflight

The existing Aura chat prompt builder now runs a deterministic answer-preparation pass before inference. It detects recall, orientation, analysis, technical and reflection requests, matches already observed Gameboard subgoals to candidate intuition roots, ranks already supplied context snippets and compiles a bounded advisory packet. It does not choose between ambiguous active roots merely by recency. A missing board stays unavailable; no fabricated goals or progress. The existing context budget is shared, the latest operator message is kept whole, and no new provider call, tool dispatch or private-data access is introduced.

This is structured pre-reasoning, not a second model or a claim that runtime has subjective thoughts. The selected model still generates the answer; model-produced claims still require evidence. The new SQLite index is not automatically searched from chat yet; only existing authorized context participates in this slice. No automatic storage of private conversation has been enabled.

Focused tests: node --test tests/nova/cognitive-chat-preflight.test.mjs. Measure answer relevance, root recall, prompt bytes, model calls and wall-clock latency against the previous chat builder before enabling broader retrieval.

## Latency requirements

The chat preflight is prepared once per turn and reused during prompt fitting and tool rounds, never across sessions. Greetings skip the new matching pass. No extra inference call or external search is added. Successful normal chat responses expose numeric preparation, observation and total server-turn timing (milliseconds; missing stages are null). These are not end-user time-to-first-token measurements. Track p50/p95 and compare with baseline on the same host and provider. Targets: simple preparation <5 ms; indexed memory lookup <30 ms and strategic preparation <100 ms once wired. These are engineering budgets, not measured guarantees. Keep the latest operator message, existing access checks and evidence intact; do not make chat wait on future library maintenance. Streaming and target-host latency remain follow-up verification.
