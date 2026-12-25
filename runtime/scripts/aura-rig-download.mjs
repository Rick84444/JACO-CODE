// Bounded retries for the pinned Aura asset. Integrity validation remains with compactRig and its output pin.
const TRANSIENT = new Set([408, 429, 500, 502, 503, 504]);
const retryableNetwork = error => ['TypeError','TimeoutError','AbortError'].includes(error?.name) ||
  ['ECONNRESET','ETIMEDOUT','EAI_AGAIN','ECONNREFUSED','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET'].includes(error?.code || error?.cause?.code);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function boundedBody(response, maxBytes) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) return Buffer.concat(chunks,size);
      size += value.byteLength;
      if (size > maxBytes) {
        try { await reader.cancel(); } catch { /* do not accept partial or oversized content */ }
        throw new Error('AURA_RIG_DOWNLOAD_TOO_LARGE');
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
}
export async function downloadPinnedRig(url, maxBytes, {fetchImpl=fetch, wait=pause}={}) {
  for (let attempt=0;attempt<3;attempt++) {
    let response, failure;
    try {
      response=await fetchImpl(url,{signal:AbortSignal.timeout(120000)});
      if (response.ok) return await boundedBody(response,maxBytes);
      failure=new Error('AURA_RIG_DOWNLOAD_'+response.status);
      try { await response.body?.cancel(); } catch { /* the response is rejected */ }
      if (!TRANSIENT.has(response.status)) throw failure;
    } catch (error) {
      // Only a transport failure can retry; integrity, size, and permanent HTTP failures remain fatal.
      if (!retryableNetwork(error)) throw error;
      failure=new Error('AURA_RIG_DOWNLOAD_NETWORK',{cause:error});
    }
    if (attempt===2) throw failure;
    await wait(attempt === 0 ? 2000 : 8000);
  }
}
