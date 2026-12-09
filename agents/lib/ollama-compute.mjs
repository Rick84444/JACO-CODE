import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {recordComputeDecision} from './compute-observations.mjs';

const DEFAULT_MAX_AGE_MS = 7 * 86400_000;
export const promptSizeClass = bytes => Number.isSafeInteger(bytes) && bytes > 0 ? Math.ceil(Math.log2(Math.max(32, bytes))) : null;
const median = values => {
  const sorted = [...values].sort((a,b) => a-b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid-1] + sorted[mid]) / 2;
};

// Explicit opt-in; without valid, comparable evidence preserve Ollama's native default.
// Match exact model and context, and do not infer quality or switch cloud providers.
export function chooseOllamaCompute({ model, numCtx, maxTokens, workload, promptBytes, env = process.env, profile, now = Date.now(), freeBytes = os.freemem() } = {}) {
  const mode = String(env.JACO_OLLAMA_COMPUTE_MODE || 'auto').toLowerCase();
  if (mode === 'cpu') return { mode:'cpu', reason:'explicit_operator_override', options:{num_gpu:0} };
  if (mode !== 'adaptive') return { mode:'auto', reason:'native_default', options:{} };
  const fallback = reason => ({mode:'auto', reason, options:{}});
  const sizeClass = promptSizeClass(promptBytes);
  if (!Number.isSafeInteger(numCtx) || !Number.isSafeInteger(maxTokens) || maxTokens < 1 || !['generate','chat'].includes(workload) || sizeClass===null) return fallback('missing_request_dimensions');
  if (freeBytes < 2 * 1024 ** 3) return fallback('low_memory_no_backend_change');
  if (!profile || profile.schema !== 'jaco.ollama-compute-profile/v1') return fallback('no_valid_profile');
  const timestamp = Date.parse(profile.observedAt);
  if (!Number.isFinite(timestamp) || timestamp > now || now-timestamp > DEFAULT_MAX_AGE_MS) return fallback('stale_profile');
  const pairs = (Array.isArray(profile.pairs) ? profile.pairs : []).filter(p =>
    p && p.model===model && p.numCtx===numCtx && p.maxTokens===maxTokens && p.workload===workload && promptSizeClass(p.promptBytes)===sizeClass && p.backendVerified===true &&
    Number.isFinite(p.cpuSeconds) && p.cpuSeconds>0 && Number.isFinite(p.autoSeconds) && p.autoSeconds>0 &&
    typeof p.id==='string' && p.id.length>0);
  const unique = [...new Map(pairs.map(p=>[p.id,p])).values()];
  if (unique.length<3) return fallback('insufficient_comparable_evidence');
  const cpu = median(unique.map(p=>p.cpuSeconds)), auto = median(unique.map(p=>p.autoSeconds));
  const wins = unique.filter(p=>p.cpuSeconds < p.autoSeconds).length;
  if (cpu <= auto * 0.9 && wins >= Math.ceil(unique.length*2/3))
    return {mode:'cpu',reason:'measured_cpu_latency_advantage',options:{num_gpu:0},samples:unique.length,cpuSeconds:cpu,autoSeconds:auto};
  return fallback('no_consistent_cpu_advantage');
}

export function ollamaComputeOptions({model,numCtx,maxTokens,workload,promptBytes,env=process.env}={}) {
  let profile;
  if (String(env.JACO_OLLAMA_COMPUTE_MODE||'').toLowerCase()==='adaptive') {
    try {
      const file = env.JACO_OLLAMA_COMPUTE_PROFILE || path.join(os.homedir(),'.jaco','hardware','ollama-compute.json');
      if (fs.statSync(file).size <= 1024*1024) profile=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    } catch { /* Missing or malformed evidence must not break inference. */ }
  }
  const decision=chooseOllamaCompute({model,numCtx,maxTokens,workload,promptBytes,env,profile});
  recordComputeDecision(decision,{model,workload});
  return decision.options;
}
