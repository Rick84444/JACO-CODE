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
      assert.ok(data && typeof data === 'object');
    }
  } catch (error) { failed = true; console.error(path, error.message); }
}
if (failed) process.exitCode = 1;
// Passing this probe is not A2A conformance, indexation, contact delivery or revenue evidence.
