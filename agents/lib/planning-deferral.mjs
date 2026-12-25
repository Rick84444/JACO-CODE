// A planner's transient refusal is a queue observation, not an action result or authority.
// Store a bounded machine code rather than raw provider text (which may contain secrets).
import { isTransientModelFailure } from './mission-health-policy.mjs';
export const PLANNING_DEFERRAL_CODES = new Set([
  'MODEL_TEMPORARILY_LIMITED', 'NO_PLANNER_AVAILABLE', 'ALL_PROVIDERS_FAILED',
  'PROVIDER_TEMPORARILY_UNAVAILABLE', 'RUNTIME_PREFLIGHT_UNAVAILABLE',
  'BROWSER_BRIDGE_UNAVAILABLE', 'TOOL_TEMPORARILY_UNAVAILABLE', 'PLANNER_DEFERRED',
]);
export function planningDeferralCode(reason) {
  const value=String(reason || '').slice(0,500);
  if (/^MODEL_TEMPORARILY_LIMITED(?:$|[:\s])/.test(value)) return 'MODEL_TEMPORARILY_LIMITED';
  if (/^NO_PLANNER_AVAILABLE(?:$|[:\s])/.test(value)) return 'NO_PLANNER_AVAILABLE';
  if (/^ALL_PROVIDERS_FAILED(?:$|[:\s])/.test(value)) return 'ALL_PROVIDERS_FAILED';
  if (isTransientModelFailure(value)) return 'PROVIDER_TEMPORARILY_UNAVAILABLE';
  if (/^RUNTIME_PREFLIGHT_UNAVAILABLE(?:$|[,\s])/.test(value)) return 'RUNTIME_PREFLIGHT_UNAVAILABLE';
  if (/^BROWSER_BRIDGE_UNAVAILABLE(?:$|[,\s])/.test(value)) return 'BROWSER_BRIDGE_UNAVAILABLE';
  return 'PLANNER_DEFERRED';
}
// Do not use caller-supplied times or error text. 2, 4, 8, 15 minutes max.
export function planningRetryDelay(attempt) { return Math.min(900_000,120_000 * 2 ** Math.max(0, Math.min(3,Number(attempt)-1))); }
