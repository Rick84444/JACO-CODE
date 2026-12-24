# Tool: retryRequest

Write an ES module that exports `async function retryRequest(url, options = {})`. It performs an HTTP request with
the global `fetch` and retries transient failures safely. It returns the final `Response` (do not throw on HTTP
error statuses).

Options:
- `method` (default `'GET'`).
- `maxRetries` (default 2): number of retries after the first attempt. Throw a `RangeError` before any request
  when it is not an integer from 0 to 10.
- `baseDelayMs` (default 100) and `maxDelayMs` (default 5000): exponential backoff `baseDelayMs * 2 ** retry`,
  capped at `maxDelayMs`.
- `sleep` (default a `setTimeout` promise): `async (ms) => void`, used for every wait so tests can control time.
- `signal`: an `AbortSignal`. If it is aborted before a request or after a wait, throw an `AbortError`
  (`DOMException` named `AbortError`) without sending another request. Pass it to `fetch`.
- `idempotent`: boolean; defaults to true for GET, HEAD, OPTIONS, PUT and DELETE and false otherwise.

Rules:
- Only idempotent requests are retried. A non-idempotent request (for example POST) is sent once.
- Retry on HTTP 408, 429, 500, 502, 503 and 504 and on network errors (fetch rejects). Other statuses are final.
- On 429 or 503 with a `Retry-After` header in seconds, wait exactly that many seconds in ms (capped at
  `maxDelayMs`) instead of the backoff.
- After the last retry return the last response, or rethrow the last network error.
