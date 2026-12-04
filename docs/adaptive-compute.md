# JACO adaptive local compute

The existing Ollama request paths can opt in to an evidence-based backend
selection with JACO_OLLAMA_COMPUTE_MODE=adaptive. The default is unchanged.
An explicit JACO_OLLAMA_COMPUTE_MODE=cpu sends num_gpu=0.

The profile defaults to ~/.jaco/hardware/ollama-compute.json (override with
JACO_OLLAMA_COMPUTE_PROFILE). It must use jaco.ollama-compute-profile/v1 and
contain observedAt and pairs with id, model, numCtx, maxTokens, backendVerified,
cpuSeconds and autoSeconds. Use independent, comparable runs with CPU and
accelerator backend verification. The current policy requires three distinct
pairs, a median CPU latency advantage of at least 10%, and CPU wins in at
least two thirds of the samples. Evidence older than seven days is ignored.

This policy does not alter model selection, context length, or cloud budgets.
It falls back to native Ollama behavior when evidence is missing, outdated,
unmatched, or available memory is low. It is not a memory admission controller.
The benchmark is a latency observation, not a measure of model quality or all
workload types. Rebenchmark representative prompt lengths before enabling
adaptive mode for production tasks. The model-pool legacy generate route is
not integrated yet.

Validation: node --test tests/nova/ollama-native.test.mjs tests/nova/ollama-compute.test.mjs
