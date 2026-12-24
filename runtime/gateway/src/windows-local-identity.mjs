// Fixed local address; no credentials, arbitrary paths or network fallback.
export const WINDOWS_LOCAL_IDENTITY_URL = 'http://127.0.0.1:3000/api/runtime/identity';
const commitPattern = /^[a-f0-9]{40}$/;
const versionPattern = /^\d+\.\d+\.\d+$/;

export function createWindowsLocalIdentityReader(release, fetchImpl = fetch) {
  if (release?.schema !== 'jaco.full-release/v1' || typeof release.sourceCommit !== 'string' ||
      !commitPattern.test(release.sourceCommit) || typeof release.version !== 'string' ||
      !versionPattern.test(release.version)) throw Error('JACO_INSTALLED_RELEASE_INVALID');
  const { sourceCommit, version } = release;
  return async () => {
    let identity;
    try {
      const response = await fetchImpl(WINDOWS_LOCAL_IDENTITY_URL, {
        method: 'GET', redirect: 'error', headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json'))
        throw Error('JACO_LOCAL_IDENTITY_RESPONSE_INVALID');
      const reader = response.body.getReader();
      const parts = [];
      let bytes = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > 16_384) throw Error('JACO_LOCAL_IDENTITY_RESPONSE_TOO_LARGE');
          parts.push(value);
        }
      } finally { await reader.cancel().catch(() => {}); }
      identity = JSON.parse(Buffer.concat(parts).toString('utf8'));
    } catch { throw Error('JACO_LOCAL_RUNTIME_UNAVAILABLE'); }
    if (identity?.success !== true || identity.primaryPort !== 3000 ||
        identity.version !== version || identity.sourceCommit !== sourceCommit)
      throw Error('JACO_LOCAL_RUNTIME_BUILD_MISMATCH');
    return { success: true, product: 'JACO CODE', version, sourceCommit,
      primaryPort: 3000, observedAt: new Date().toISOString(), transport: 'local-stdio' };
  };
}
