import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AURA_STAGE_FILES } from '../../runtime/operator-stage/assets.mjs';
import { readComputerResourceCounters } from '../../runtime/src/server/connected/computerHealth.mjs';
import { projectSystemInsight, systemInsightRows, renderSystemInsight, SYSTEM_INSIGHT_PATH } from '../../site/jacocode.com/public/link/system-insight.mjs';
import { validateRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';

test('runtime projection forwards only fixed statuses, numeric resource fields and canonical version', () => {
  const marker='PRIVATE_TEST_MARKER';
  const projected=projectSystemInsight({
    services:{substrate:'READY (200)',seer:'AUTH_REQUIRED (401)',novaBridge:'UNVERIFIED (200)',chromeCdp:'DISCOVERABLE (200)',
      cdpBridge:'UNAVAILABLE ('+marker+')',unexpected:marker,gateway:'NOT_A_STATUS_'+marker},
    resources:{cpuCores:8,cpuLoadPct:null,memoryUsedPct:46.5,diskUsedPct:101,hostname:marker},
    releaseVersion:'0.24.0',profile:'full',log:marker,pending:[marker],
  });
  assert.equal(projected.evidence,'RUNTIME_SELF_REPORT');
  assert.equal(projected.services.length,8);
  assert.equal(projected.services.find(x=>x.id==='gateway').status,'UNVERIFIED');
  assert.equal(projected.services.find(x=>x.id==='chromeCdp').status,'DISCOVERABLE');
  assert.deepEqual(projected.resources,{cpuCores:8,cpuLoadPct:null,memoryUsedPct:47,diskUsedPct:null});
  const rows=systemInsightRows(projected);
  assert.ok(rows.some(x=>x[0]==='Operation history'&&x[1].startsWith('UNVERIFIED')));
  assert.ok(rows.some(x=>x[0]==='CPU'&&x[1].includes('UNVERIFIED')));
  assert.equal(JSON.stringify({projected,rows}).includes(marker),false);
  assert.equal(projectSystemInsight({releaseVersion:marker}).releaseVersion,null);
  assert.equal(systemInsightRows({evidence:'RUNTIME_SELF_REPORT',services:[{id:'gateway',status:marker}]}),null);
});

test('resource counter uses only bounded OS statistics and preserves unknown Windows CPU load', () => {
  const osImpl={totalmem:()=>100,freemem:()=>42,cpus:()=>[{},{}],loadavg:()=>{throw Error('must not sample Windows load');},
    hostname:()=>{throw Error('must not read host name');}};
  const fsImpl={statfsSync:()=>({blocks:100,bsize:1,bavail:35}),readFileSync:()=>{throw Error('must not read files');}};
  assert.deepEqual(readComputerResourceCounters({osImpl,fsImpl,platform:'win32'}),{
    cpuCores:2,cpuLoadPct:null,memoryUsedPct:58.00000000000001,diskUsedPct:65
  });
});

test('local and Link use the same renderer; paired protocol denies both read and write for new preview', () => {
  const document={createElement:tag=>({tag,children:[],append(...children){this.children.push(...children);},
    replaceChildren(...children){this.children=children;},setAttribute(){}})};
  const root=document.createElement('main');
  renderSystemInsight(document,root,null);
  assert.match(root.children[1].textContent,/^UNVERIFIED/);
  renderSystemInsight(document,root,projectSystemInsight({services:{substrate:'READY'},releaseVersion:'0.24.0'}));
  assert.equal(root.children[2].tag,'dl');
  assert.equal(root.children[2].children[1].textContent,'0.24.0');
  assert.deepEqual(Object.keys(AURA_STAGE_FILES).filter(x=>x==='vendor/system-insight.mjs'),['vendor/system-insight.mjs']);
  assert.equal(validateRemoteCall({method:'GET',path:SYSTEM_INSIGHT_PATH}).ok,false);
  assert.equal(validateRemoteCall({method:'POST',path:SYSTEM_INSIGHT_PATH}).ok,false);
  const server=fs.readFileSync(new URL('../../runtime/server.ts',import.meta.url),'utf8');
  assert.match(server,/if \(process\.env\.JACO_SYSTEM_INSIGHT_PREVIEW !== '1' \|\| \(req as any\)\.ideSession\)/);
  assert.match(server,/app\.head\(SYSTEM_INSIGHT_PATH, gateSystemInsight, \(_req, res\) => res\.status\(204\)\.end\(\)\)/);
});
