// Fixed first-party operation. No caller-provided command, path, host or arguments.
export const NATIVE_NODE_PATH = '/api/aura/workbench/link/native/node-version';
export const NATIVE_GIT_PATH = '/api/aura/workbench/link/native/git-fixture-status';
export const NATIVE_GIT_OPERATION = 'git_fixture_status';
export const isNativeReadPath = path => path === NATIVE_NODE_PATH || path === NATIVE_GIT_PATH;
export const nativeGitStatus = value => ['CLEAN','MODIFIED','MISSING'].includes(value) ? value : null;
export const NATIVE_NODE_OPERATION = 'node_version';
export const NATIVE_READ_ADMISSION = { prefix: 'native-read:v1:', perHour: 30, kept: 10000 };
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
export const nativeNodeVersion = value => typeof value === 'string' && VERSION.test(value) ? value : null;

const explanations = {
  DONE: 'Node-versionen lästes på vald JACO-dator.',
  UNAVAILABLE: 'Avläsningen är inte tillgänglig på vald JACO-dator.',
  UNKNOWN: 'Utfallet är okänt. Samma begäran körs inte igen.',
  CONFLICT: 'Detta begärans-id hör redan till en annan begäran.',
  RATE_LIMITED: 'För många lokala avläsningar den senaste timmen.',
};
/** Only an operation identifier, result and a validated version. No raw output or error. */
export function nativeReadReceipt(state, version, duplicate = false, operation = NATIVE_NODE_OPERATION) {
  const clean = state === 'DONE' ? (operation === NATIVE_GIT_OPERATION ? nativeGitStatus(version) : nativeNodeVersion(version)) : null;
  if (state === 'DONE' && !clean) state = 'UNKNOWN';
  return { operation, state,
    exit: state === 'DONE' ? 0 : null, ...(clean ? { excerpt: clean } : {}),
    ...(duplicate ? { duplicate: true } : {}), message: state === 'DONE' && operation === NATIVE_GIT_OPERATION ? 'Den syntetiska arbetsfilen jämfördes med sitt Git-index.' : explanations[state] };
}
