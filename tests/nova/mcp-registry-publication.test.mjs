import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
const read=p=>fs.readFileSync(new URL('../../'+p,import.meta.url));
const json=p=>JSON.parse(read(p));
test('public registry metadata matches the existing OAuth Harness, not a local npm package',()=>{
 const m=json('server.json'), plugin=json('plugins/jaco/.mcp.json');
 assert.equal(m.name,'io.github.Rick84444/jaco-agentic-chat-harness');
 assert.equal(m.repository.url,'https://github.com/Rick84444/JACO-CODE');
 assert.equal(m.remotes.length,1); assert.equal(m.remotes[0].url,plugin.mcpServers.jaco.url);
 assert.equal(m.remotes[0].type,'streamable-http');assert.equal(m.packages,undefined);
 assert.ok(m.description.length<=100);
 const gateway=read('site/jacocode.com/mcp-gateway.mjs').toString();
 assert.ok(gateway.includes("serverInfo: { name: 'jaco', title: 'JACO', version: '"+m.version+"' }"));
});
test('public publisher requires a manual main dispatch with explicit publish and scoped identity',()=>{
 const w=read('.github/workflows/jaco-mcp-registry.yml').toString();
 assert.match(w,/workflow_dispatch:[\s\S]*?publish:[\s\S]*?default: false/);
 assert.match(w,/if: github.event_name == 'workflow_dispatch' && inputs.publish == true && github.ref == 'refs\/heads\/main' && github.repository == 'Rick84444\/JACO-CODE'/);
 assert.equal((w.match(/id-token: write/g)||[]).length,1);
 assert.match(w,/cosign verify-blob/);assert.match(w,/login github-oidc/);assert.match(w,/AUTHENTICATION_REQUIRED/);
 assert.doesNotMatch(w,/secrets\.|npm publish/);
});
test('Claude directory icon and privacy are explicit, with no claim of unverified screen control',()=>{
 const m=json('plugins/jaco/.claude-plugin/plugin.json'), icon=read('plugins/jaco/'+m.icon);
 assert.equal(m.privacyPolicyUrl,'https://jacocode.com/privacy.html');
 assert.deepEqual([icon.readUInt32BE(16),icon.readUInt32BE(20)],[512,512]);assert.ok(icon.length<2_000_000);
 const readme=read('plugins/jaco/README.md').toString();
 assert.match(readme,/Intelligens Connect \(formerly Gameboard\)/);
 assert.match(readme,/not yet verified on the live Harness stay hidden/);
 assert.doesNotMatch(readme,/LaserVision|HandsOff/);
});
