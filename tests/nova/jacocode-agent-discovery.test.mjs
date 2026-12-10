import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
const read = name => readFileSync(new URL('../../site/jacocode.com/public/'+name,import.meta.url),'utf8');
const html=read('agents.html'), catalog=JSON.parse(read('agent-services.json'));
test('agent discovery is linked and indexable',()=>{assert.match(read('index.html'),/href="\/agents\.html"/);assert.match(read('sitemap.xml'),/https:\/\/jacocode\.com\/agents/);assert.match(html,/rel="canonical" href="https:\/\/jacocode\.com\/agents"/);assert.doesNotMatch(html,/noindex/i);assert.equal((html.match(/<h1[\s>]/g)||[]).length,1);assert.match(read('llms.txt'),/https:\/\/jacocode\.com\/agent-services\.json/);});
test('catalog is a nonbinding discovery document, not a fictional live endpoint',()=>{assert.equal(catalog.services.length,1);const s=catalog.services[0];assert.equal(s.pricing.indicativePilotPrice,4900);assert.equal(s.pricing.binding,false);assert.equal(s.request.binding,false);assert.equal(s.automation.executionEndpoint,null);assert.equal(s.automation.paymentEndpoint,null);assert.match(html,/SEK 4,900/);assert.match(html,/hello@jacocode\.com/);assert.equal(catalog.protocols.publicA2AExecution,'not offered');});
test('page metadata and local assets are consistent',()=>{const schema=JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)[1]);assert.equal(schema['@type'],'Service');assert.equal(schema.url,catalog.discoveryUrl);for(const [,href] of html.matchAll(/href="(\/[^"#?]+)"/g))assert.ok(existsSync(new URL('../../site/jacocode.com/public'+href,import.meta.url)),href);});

test('website deploy preserves the dashboard-owned private Link settings',()=>{
  const config=JSON.parse(readFileSync(new URL('../../site/jacocode.com/wrangler.jsonc',import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,''));
  assert.equal(config.keep_vars,true);
  assert.equal(Object.hasOwn(config.vars??{},'LINK_ENABLED'),false);
  assert.equal(Object.hasOwn(config.vars??{},'LINK_OWNER_EMAIL'),false);
});
