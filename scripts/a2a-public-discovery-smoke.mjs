// Read-only public discovery probe. Node 20+. No paid calls, credentials or redirects off origin.
import assert from 'node:assert/strict';
const origin = 'https://jacocode.com';
const paths = ['/', '/robots.txt', '/sitemap.xml', '/agents', '/agent-services.json', '/llms.txt', '/.well-known/agent-card.json', '/.well-known/agent.json'];
let failed = false;
for (const path of paths) {
  try {
    const response = await fetch(origin + path, {redirect:'manual', signal:AbortSignal.timeout(15000)});
    const type = response.headers.get('content-type') || '';
    const body = await response.text();
    console.log(JSON.stringify({path,status:response.status,type,bytes:Buffer.byteLength(body)}));
    if (path.includes('agent-card') || path.endsWith('/agent.json')) {
      // Cards are optional until a real protocol is implemented.
      if (response.status === 404) continue;
    }
    assert.equal(response.status,200);
    if (path.endsWith('.json')) {
      assert.match(type,/application\/(?:[\w.+-]*\+)?json/i);
      const data = JSON.parse(body);
      assert.ok(data && typeof data === 'object' && !Array.isArray(data));
      if (path === '/agent-services.json') {
        assert.equal(data.schemaVersion, '1.0');
        assert.equal(data.provider?.url, origin + '/');
        assert.equal(data.discoveryUrl, origin + '/agents');
        assert.ok(Array.isArray(data.services) && data.services.length > 0);
        const ids = new Set();
        for (const service of data.services) {
          for (const key of ['id', 'name', 'description']) {
            assert.ok(typeof service[key] === 'string' && service[key].trim(), key);
          }
          assert.ok(!ids.has(service.id), 'duplicate service id');
          ids.add(service.id);
          for (const key of ['inputs', 'outputs', 'constraints']) {
            assert.ok(Array.isArray(service[key]) && service[key].length > 0 &&
              service[key].every(x => typeof x === 'string' && x.trim()), key);
          }
          assert.equal(service.status, 'quote_required');
          assert.equal(service.pricing?.currency, 'SEK');
          assert.ok(Number.isFinite(service.pricing?.indicativePilotPrice) &&
            service.pricing.indicativePilotPrice > 0);
          assert.equal(service.pricing.binding, false);
          assert.equal(service.request?.type, 'email');
          assert.match(service.request.address, /^[^@\\s]+@jacocode\\.com$/i);
          assert.equal(service.request.address, data.provider.contact);
          assert.ok(typeof service.request.subject === 'string' && service.request.subject.trim());
          assert.equal(service.request.binding, false);
          assert.equal(service.automation?.executionEndpoint, null);
          assert.equal(service.automation?.paymentEndpoint, null);
        }
        for (const key of ['publicA2AExecution', 'publicMCPExecution', 'automatedPayment'])
          assert.equal(data.protocols?.[key], 'not offered');
      }
    }
  } catch (error) { failed = true; console.error(path, error.message); }
}
if (failed) process.exitCode = 1;
// Passing this probe is not A2A conformance, indexation, contact delivery or revenue evidence.
