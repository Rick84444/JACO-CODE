# Ryzen 5 7530U workstation research — 2026-12-04

Hardware verified locally: 6 physical cores, 12 logical threads, two 8 GiB
memory modules configured at DDR4-3200, integrated Radeon, Vulkan 1.3.260.
Ollama 0.40.21. Windows runtime remains pinned to candidate-ff942a6d.

## External evidence (not local measurements)
- https://github.com/ggml-org/llama.cpp/discussions/28496 — same CPU on Windows
  with concurrent avatar rendering. Test partial GPU offload and batch sizes;
  memory headroom does not guarantee frame-rate headroom.
- https://devcommunity.amd.com/t/gemma-4-e2b-on-a-laptops-integrated-radeon-gpu-with-llama-cpp-vulkan-and-a-speculative-drafter/1611
  — same CPU on Debian, author reports 32.37 decode tokens/s and about 41 with
  a speculative drafter. Reproduce independently on Windows before adoption.
- https://github.com/ggml-org/llama.cpp/blob/master/docs/development/token_generation_performance_tips.md
  — sweep thread counts to avoid CPU oversubscription.
- https://github.com/ggml-org/llama.cpp/blob/master/tools/llama-bench/README.md
  — separate prompt processing and generation, record repetitions.
- https://github.com/ollama/ollama/blob/main/docs/gpu.mdx — native Vulkan support.
- https://www.reddit.com/r/LocalLLM/comments/1wlf8x5/i_benchmarked_13_modelquant_configs_on_a_gpu_with/
  — community quantization study on a different Vega APU; hypothesis only.

## Local observations
Qwen2.5 1.5B Q4_0, cold model, 45 prompt tokens, 64 generated tokens,
2048 context. CPU threads 4/6/8/12: decode 25.03/22.14/20.43/18.76 t/s;
prefill 68.63/84.37/93.81/105.96 t/s; total 5.33/5.11/5.30/5.55 s.
One observation per setting, thread counts confirmed in logs.

Longer prompt: 682 prompt tokens, 64 output tokens, 4096 context.
CPU 4 threads: 85.47 prefill t/s, 24.20 decode t/s, 11.95 s total.
Auto Vulkan 6 threads: 170.57 prefill t/s, 19.21 decode t/s, 10.37 s total.
CPU 6-thread run not attempted because available RAM dropped below 1.5 GiB.
Backend and thread counts confirmed for both completed observations.
These are not a controlled repeated backend comparison (thread count differs).

## Decisions
Match request kind and approximate prompt-byte class as well as model,
context and output limit. A byte bucket is not a tokenizer; representative
measurements and repeated tests remain required. Do not extrapolate generate
benchmarks to chat or tool calls. Do not globally force CPU or reduce context.
Preserve existing native behavior unless explicitly opted in. A RAM guard
for benchmark execution is separate from runtime admission control.

Prioritize repeatable cold/warm tests, memory peaks, avatar frame latency,
then partial offload, Gemma E2B and speculative decoding in an isolated
benchmark. Do not install competing services or change graphics drivers
without evidence and rollback. Record partial results when a run aborts.
