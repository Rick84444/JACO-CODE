# Intuition-centered cognition: implementation slice 1

Aura remains the sole operator agent; the canonical mission graph owns operator intent and lifecycle. The existing Continuum CognitiveKernel, KnowledgeStore, event ledger, and CognitiveContinuityRuntime remain the canonical owners of their respective state. This change adds a local index over Memory Store V2 and orientation in the existing model Context Packet, not a second scheduler or database.

- Gateway dispatch preserves the canonical intuition ID and original statement in the mission parent; the runtime carries it into the bounded Context Packet. Missing original statements are explicit nulls.
- Cognitive Library indexes typed memory references, keys, keywords and Swedish/English aliases. Many-to-many links resolve recurring subgoals to multiple roots. It records source references and versioned observed intuition events, not executable goals.
- Existing action/error/code memory writes index local tags. No raw conversation is copied. The index is not encrypted; never write private text, private source paths or credentials into it. Private entries are excluded from recall and keywords are not indexed. No remote endpoint or provider disclosure added.
- The local facade exposes recordIntuition, indexMemory, recall and history. Callers must supply canonical source IDs and lifecycle events; the index cannot activate, stop or revise a goal. It does not infer a root from similarity alone.
- Existing policy and evidence checks remain unchanged. No model output is verification.

Not yet wired: automatic canonical lifecycle-event ingestion; attaching existing action logs to their active intuition; retrieval from the index in chat or model context; semantic/vector and graph ranking; consolidation and provenance-aware conversation compression; authenticated ChatGPT bridge integration; GUI and real Windows deployment. These are explicit follow-up gates, not shipped capabilities.

Focused tests: node --test tests/nova/intuition-cognitive-library.test.mjs (Node 24). Run npm test and runtime server build before merging. Compare baseline vs new on goal drift, recall precision, privacy isolation, token cost and restart recovery.
