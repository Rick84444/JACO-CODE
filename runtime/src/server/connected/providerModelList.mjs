// One authenticated model-list reader for discovery, registration and runtime scans.
// Never silently truncate; bound hostile responses and report incomplete catalogs as errors.
import { createHash } from 'node:crypto';
import { keyRefused } from './providerCatalog.mjs';
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_MODELS = 10_000;
const MAX_PAGES = 32;
const sha = value => createHash('sha256').update(value).digest('hex');

async function boundedBody(response, remaining) {
  if (!response.body?.getReader) {
    const body = await response.text();
    if (Buffer.byteLength(body) > remaining) throw Error('PROVIDER_MODEL_CATALOG_LIMIT');
    return body;
  }
  const reader = response.body.getReader(), chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > remaining) { await reader.cancel(); throw Error('PROVIDER_MODEL_CATALOG_LIMIT'); }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { reader.releaseLock(); }
}

export async function readProviderModels(href, { headers = {}, fetchImpl = fetch, timeoutMs = 6000 } = {}) {
  const started = Date.now(), endpoint = new URL(href);
  const seen = new Set(), ids = new Set(), evidence = [], hashes = [];
  let next = new URL(endpoint), bytes = 0, status = null;
  const signal = AbortSignal.timeout(timeoutMs);
  const finish = extra => ({ status, models: [], evidence, ms: Date.now()-started,
    responseHash: hashes.length === 1 ? hashes[0] : sha(JSON.stringify(hashes)), ...extra });
  try {
    for (let page=0; page<MAX_PAGES; page++) {
      if (seen.has(next.href)) return finish({ error:'PROVIDER_MODEL_CATALOG_CURSOR_LOOP' });
      seen.add(next.href);
      const before = Date.now();
      // Pagination is generated from the original endpoint, never a provider-supplied URL.
      const res = await fetchImpl(next.href, { headers, redirect:'error', signal });
      status = res.status;
      evidence.push({ url: endpoint.href, page:page+1, status, ms: Date.now()-before });
      const body = await boundedBody(res, MAX_BYTES-bytes);
      bytes += Buffer.byteLength(body); hashes.push(sha(body));
      if (status !== 200 || res.ok === false) return finish({ error:page?'PROVIDER_MODEL_CATALOG_INCOMPLETE':undefined, refused:keyRefused(status,body) });
      let value;
      try { value=JSON.parse(body); } catch { return finish({error:'PROVIDER_MODELS_INVALID'}); }
      const openai=Array.isArray(value?.data);
      const rows=openai?value.data:Array.isArray(value?.models)?value.models:null;
      if (!rows) return finish({error:'PROVIDER_MODELS_INVALID'});
      for (const row of rows) {
        const id=openai?row?.id:typeof row==='string'?row:row?.id||row?.name||row?.model;
        if(typeof id!=='string'||!id.trim()||id.length>512||/[\x00-\x1f\x7f]/.test(id)) return finish({error:'PROVIDER_MODELS_INVALID'});
        ids.add(id);
        if(ids.size>MAX_MODELS) return finish({error:'PROVIDER_MODEL_CATALOG_LIMIT'});
      }
      if(value.has_more!==true) {
        if(value.next_page_token||value.nextPageToken||value.next) return finish({error:'PROVIDER_MODEL_CATALOG_INCOMPLETE'});
        return finish({models:[...ids],complete:true});
      }
      const cursor=value.last_id;
      if(typeof cursor!=='string'||!cursor||cursor.length>512) return finish({error:'PROVIDER_MODEL_CATALOG_INCOMPLETE'});
      next=new URL(endpoint);
      next.searchParams.set(endpoint.hostname==='api.anthropic.com'?'after_id':'after',cursor);
    }
    return finish({error:'PROVIDER_MODEL_CATALOG_LIMIT'});
  } catch(error) {
    const code=error?.message==='PROVIDER_MODEL_CATALOG_LIMIT'?error.message:signal.aborted?'TIMEOUT':'PROVIDER_MODELS_UNREACHABLE';
    evidence.push({url:endpoint.href,status:null,ms:Date.now()-started,error:code});
    return finish({error:code});
  }
}
