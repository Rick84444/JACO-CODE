import http from 'node:http';
export const entry = 'retryRequest';
async function withServer(handler, fn) {
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req.method); const [status, headers = {}] = handler(hits.length, req); res.writeHead(status, headers); res.end(String(status)); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  try { return await fn(`http://127.0.0.1:${server.address().port}/x`, hits); }
  finally { server.closeAllConnections?.(); await new Promise(r => server.close(r)); }
}
const noSleep = async () => {};
export const cases = [
  { name: 'GET retries 503 twice and returns the 200', run: m => withServer(n => [n < 3 ? 503 : 200], async (url, hits) => {
    const r = await m.retryRequest(url, { maxRetries: 2, sleep: noSleep }); return r.status === 200 && hits.length === 3; }) },
  { name: 'POST is sent once even on 503', run: m => withServer(() => [503], async (url, hits) => {
    const r = await m.retryRequest(url, { method: 'POST', maxRetries: 3, sleep: noSleep }); return r.status === 503 && hits.length === 1; }) },
  { name: 'POST with idempotent:true is retried', run: m => withServer(n => [n < 2 ? 502 : 201], async (url, hits) => {
    const r = await m.retryRequest(url, { method: 'POST', idempotent: true, sleep: noSleep }); return r.status === 201 && hits.length === 2; }) },
  { name: 'HTTP 400 is final', run: m => withServer(() => [400], async (url, hits) => {
    const r = await m.retryRequest(url, { sleep: noSleep }); return r.status === 400 && hits.length === 1; }) },
  { name: '429 with Retry-After: 2 waits 2000 ms', run: m => withServer(n => n === 1 ? [429, { 'Retry-After': '2' }] : [200], async (url, hits) => {
    const waits = []; const r = await m.retryRequest(url, { sleep: async ms => { waits.push(ms); } });
    return r.status === 200 && hits.length === 2 && waits.length === 1 && waits[0] === 2000 || `waits=${JSON.stringify(waits)} hits=${hits.length}`; }) },
  { name: 'Retry-After is capped at maxDelayMs', run: m => withServer(n => n === 1 ? [503, { 'Retry-After': '60' }] : [200], async url => {
    const waits = []; await m.retryRequest(url, { maxDelayMs: 1500, sleep: async ms => { waits.push(ms); } }); return waits[0] === 1500 || `waits=${JSON.stringify(waits)}`; }) },
  { name: 'exponential backoff 100, 200 then gives up with last response', run: m => withServer(() => [500], async (url, hits) => {
    const waits = []; const r = await m.retryRequest(url, { maxRetries: 2, sleep: async ms => { waits.push(ms); } });
    return r.status === 500 && hits.length === 3 && JSON.stringify(waits) === '[100,200]' || `waits=${JSON.stringify(waits)} hits=${hits.length}`; }) },
  { name: 'maxRetries 11 throws RangeError before any request', run: m => withServer(() => [200], async (url, hits) => {
    try { await m.retryRequest(url, { maxRetries: 11, sleep: noSleep }); return false; } catch (e) { return e instanceof RangeError && hits.length === 0; } }) },
  { name: 'pre-aborted signal sends nothing and throws AbortError', run: m => withServer(() => [200], async (url, hits) => {
    const ac = new AbortController(); ac.abort();
    try { await m.retryRequest(url, { signal: ac.signal, sleep: noSleep }); return false; } catch (e) { return e?.name === 'AbortError' && hits.length === 0; } }) },
  { name: 'abort during backoff prevents the next request', run: m => withServer(() => [503], async (url, hits) => {
    const ac = new AbortController();
    try { await m.retryRequest(url, { maxRetries: 3, signal: ac.signal, sleep: async () => ac.abort() }); return false; }
    catch (e) { return e?.name === 'AbortError' && hits.length === 1 || `name=${e?.name} hits=${hits.length}`; } }) },
  { name: 'network error is retried and then rethrown', run: async m => {
    const server = http.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port; await new Promise(r => server.close(r));
    let waits = 0; try { await m.retryRequest(`http://127.0.0.1:${port}/x`, { maxRetries: 2, sleep: async () => { waits++; } }); return false; }
    catch (e) { return waits === 2 || `waits=${waits}`; } } },
];
