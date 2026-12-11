// AKOOL VFX pilot: read-only by design; no media upload or paid render.
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

export function createAkoolPreflight({ apiKey = process.env.AKOOL_API_KEY, fetchImpl = globalThis.fetch } = {}) {
  async function get(path, params = {}) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('AKOOL_API_KEY_MISSING');
    const url = new URL(path, 'https://openapi.akool.com');
    for (const [k,v] of Object.entries(params)) url.searchParams.set(k,v);
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET', headers: { 'x-api-key': apiKey, Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(15000)
      });
    } catch { throw new Error('AKOOL_TRANSPORT_FAILED'); }
    if (!response.ok) throw new Error('AKOOL_HTTP_' + response.status);
    const body = await response.json().catch(() => null);
    if (body?.code !== 1000) throw new Error('AKOOL_API_REJECTED');
    return body.data;
  }
  return Object.freeze({
    async credit() {
      const data = await get('/api/open/v3/faceswap/quota/info');
      if (!Number.isFinite(data?.credit) || data.credit < 0) throw new Error('AKOOL_INVALID_CREDIT');
      return { state: 'AUTHENTICATED', credit: data.credit, paidJobSubmitted: false };
    },
    async status(id) {
      if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) throw new Error('AKOOL_INVALID_JOB_ID');
      const data = await get('/api/open/v3/faceswap/result/listbyids', { _ids: id });
      const job = Array.isArray(data?.result) && data.result.find(row => row?._id === id);
      if (!job) throw new Error('AKOOL_JOB_NOT_FOUND');
      const state = ({1:'QUEUED',2:'PROCESSING',3:'SUCCEEDED',4:'FAILED'})[job.faceswap_status];
      if (!state) throw new Error('AKOOL_UNKNOWN_JOB_STATUS');
      // Deliberately omit private result URLs and other customer data from stdout.
      return { id, state, resultAvailable: state === 'SUCCEEDED' && typeof job.url === 'string' && job.url.startsWith('https://'), paidJobSubmitted: false };
    }
  });
}

async function selfTest() {
  let calls = 0;
  const mock = async (url, opts) => {
    calls++;
    assert.equal(url.origin,'https://openapi.akool.com');
    assert.equal(opts.method,'GET');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers['x-api-key'],'fixture');
    const id = 'a'.repeat(24);
    const data = url.pathname.endsWith('/quota/info') ? {credit:42} :
      {result:[{_id:id,faceswap_status:3,url:'https://example.invalid/private'}]};
    return new Response(JSON.stringify({code:1000,data}));
  };
  const client = createAkoolPreflight({apiKey:'fixture',fetchImpl:mock});
  assert.equal((await client.credit()).credit,42);
  assert.deepEqual(await client.status('a'.repeat(24)),{id:'a'.repeat(24),state:'SUCCEEDED',resultAvailable:true,paidJobSubmitted:false});
  await assert.rejects(client.status('bad'),/INVALID_JOB_ID/);
  await assert.rejects(createAkoolPreflight({apiKey:'',fetchImpl:mock}).credit(),/MISSING/);
  await assert.rejects(createAkoolPreflight({apiKey:'fixture',fetchImpl:async()=>new Response('{}',{status:401})}).credit(),/HTTP_401/);
  await assert.rejects(createAkoolPreflight({apiKey:'fixture',fetchImpl:async()=>new Response('{"code":999}')}).credit(),/API_REJECTED/);
  assert.equal(calls,2);
  return {state:'MOCK_TESTS_PASSED',paidJobSubmitted:false};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command,id] = process.argv.slice(2);
    const client = createAkoolPreflight();
    const result = command === 'self-test' ? await selfTest() :
      command === 'credit' ? await client.credit() :
      command === 'status' ? await client.status(id) : null;
    if (!result) throw new Error('USAGE: node akool-preflight.mjs self-test|credit|status <id>');
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
