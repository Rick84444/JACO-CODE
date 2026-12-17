const RETRY = new Set([408, 429, 500, 502, 503, 504]);
const IDEMPOTENT = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']);
const abortError = () => new DOMException('The operation was aborted.', 'AbortError');
export async function retryRequest(url, { method = 'GET', maxRetries = 2, baseDelayMs = 100, maxDelayMs = 5000,
  sleep = ms => new Promise(r => setTimeout(r, ms)), signal, idempotent } = {}) {
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 10) throw new RangeError('maxRetries must be 0..10');
  const verb = method.toUpperCase();
  const canRetry = idempotent ?? IDEMPOTENT.has(verb);
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw abortError();
    let response, error;
    try { response = await fetch(url, { method: verb, signal }); } catch (e) { if (e?.name === 'AbortError') throw e; error = e; }
    const last = !canRetry || attempt >= maxRetries;
    if (response && (!RETRY.has(response.status) || last)) return response;
    if (error && last) throw error;
    let wait = Math.min(baseDelayMs * 2 ** attempt, maxDelayMs);
    const ra = response && (response.status === 429 || response.status === 503) ? response.headers.get('retry-after') : null;
    if (ra !== null && /^\d+$/.test(ra.trim())) wait = Math.min(Number(ra) * 1000, maxDelayMs);
    await response?.body?.cancel();
    await sleep(wait);
    if (signal?.aborted) throw abortError();
  }
}
