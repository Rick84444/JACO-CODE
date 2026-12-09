---
name: jaco-evidence-optimization
description: Research, benchmark, and improve JACO hardware, runtime and model capabilities using reproducible evidence, controlled experiments, regression tests and safe Git integration.
tasks: [mcp-call]
---

# JACO Evidence Optimization

Convert operator intuition into measurable, reusable capability. Use this skill for hardware optimization, local inference, runtime stability and engineering improvements.

## Method
1. Establish the active deployment, commit, OS, CPU, GPU, memory, model IDs, provider status and actual tool access. Protect live missions, credentials, operator data and remote access. Distinguish development checkout from running build.
2. Read relevant upstream source, releases, issues and community benchmarks. Record URLs, dates, hardware, software versions and limits. Treat external findings as hypotheses, never local proof. Do not execute commands copied from untrusted sources blindly.
3. Form competing hypotheses, define success metrics and falsifiers. Measure baseline before changes. For inference compare identical model, quantization, prompt, context, output cap and seed; vary one factor, alternate test order, repeat at least three comparable pairs. Separate prompt processing, generation, cold/warm latency, RAM pressure and avatar responsiveness. Verify backend and thread counts from logs.
4. Abort benchmarks under unsafe memory pressure or when inference is already occupied. Preserve partial observations. Avoid global CPU/GPU forcing, context truncation, duplicate runtimes and destructive cleanup. Do not make paid calls unless within authorized budget.
5. Implement the smallest improvement in the existing architecture. Work on an isolated branch from current upstream; exclude unrelated local commits. Apply existing coding contracts for code changes. Run unit and regression tests, verify diff and preserve rollback. Do not claim a merge or deployment without its receipt.
6. Store structured observations with provenance, version, workload, timestamps, sample IDs, limitations and failed trials. Separate proposed, locally verified, merged, deployed and independently reproduced statuses. Scope promotion to matched evidence; stale or insufficient evidence must retain known default behavior.
7. Update the existing skill or knowledge object, not a competing memory service. Report actual gains, remaining risks, next experiment and exact commit/test receipts. Never infer tool quality from text throughput alone.

## Local reference
- agents/lib/ollama-compute.mjs: evidence-gated backend policy.
- docs/adaptive-compute.md and docs/adaptive-compute-ryzen7530u-research.md: implementation and experiment references.
- Upstream llama.cpp performance tips and llama-bench documentation.
- AURA Gameboard goal -> hypothesis -> experiment -> evidence -> decision -> reusable skill.

## Completion
A result is verified only when a real tool or test receipt supports it. A skill is reusable when its conditions, constraints, fallback, evidence and falsifiers are explicit. Do not fabricate unavailable tool output or suggest work occurred between turns unless an actual scheduled task ran.
