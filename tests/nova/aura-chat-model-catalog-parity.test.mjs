import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../../runtime/server.ts',import.meta.url),'utf8');
const start=source.indexOf("app.get('/api/aura/chat/models', requireLocalUi, async (_req, res) => {");
assert.ok(start>=0);
const end=source.indexOf('\n  });',start);
assert.ok(end>start);
const route=source.slice(start,end+6).replace(/\(p: any\)/g,'(p)').replace(/\(row: any\)/g,'(row)');
async function invoke(plannerState){
 let handler,output;
 const context={app:{get(_path,_guard,h){handler=h;}},requireLocalUi(){},process:{env:{}},plannerState,auraOllamaModelCatalog:()=>[],auraChatProviderCatalog:()=>[],connectedRuntime:{providers:{scan:async()=>[]}},continuumSurface:{runtime:{economic:{snapshot:()=>({policy:{dailyCloudUsd:0}})}}}};
 vm.runInNewContext(route,context);
 const headers={};
 await handler({}, {setHeader(k,v){headers[k]=v;},json(v){output=v;}});
 assert.equal(headers['Cache-Control'],'no-store');
 return JSON.parse(JSON.stringify(output));
}
test('manual catalog reports the canonical selection without becoming a model owner',async()=>{
 const selection={provider:'chatgpt-plan',model:'gpt-6-luna',by:'operator'};
 const v=await invoke(async()=>({success:true,choice:selection}));
 assert.deepEqual(v.canonicalChoice,selection);assert.equal(v.canonicalChoiceState,'SELECTED');assert.equal(v.canonicalChoiceSource,'/api/aura/model');assert.equal(v.default,'seer');assert.equal(v.scope,'manual-chat-only');
});
test('catalog distinguishes unavailable canonical authority from absent selection',async()=>{
 const fail=await invoke(async()=>{throw Error('unavailable');});
 assert.equal(fail.canonicalChoice,null);assert.equal(fail.canonicalChoiceState,'UNAVAILABLE');
 const empty=await invoke(async()=>({success:true,choice:null}));assert.equal(empty.canonicalChoiceState,'UNSELECTED');assert.equal(empty.canonicalChoice,null);
});

test('Desktop and IDE dispatch normal turns without a browser-local model override', () => {
 const ide=readFileSync(new URL('../../runtime/src/components/AuraChatPanel.tsx',import.meta.url),'utf8');
 const stage=readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
 const ideSend=ide.match(/fetch\('\/api\/aura\/chat', \{([\s\S]+?)\}\),\n/);
 const stageSend=stage.match(/api\('\/api\/aura\/chat', \{([\s\S]+?)\}, 370000\)/);
 assert.ok(ideSend, 'found actual IDE dispatch');
 assert.ok(stageSend, 'found actual Desktop dispatch');
 for(const dispatch of [ideSend[1],stageSend[1]]) assert.doesNotMatch(dispatch,/\b(?:selectedProvider|selectedModel|model)\s*[:,]/);
 assert.doesNotMatch(ide,/jaco:aura:chat-(?:model|provider):/);
 assert.match(ide,/const choice = data\.canonicalChoice/);
 assert.match(ide,/onClick=\{applyModel\}/);
 assert.equal(ide.match(/fetch\('\/api\/aura\/model'/g)?.length,1);
});

test('Desktop opens a local focused IDE page, not another chat or a second runtime', () => {
 const stage=readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
 const ide=readFileSync(new URL('../../runtime/src/components/JacoAuraComputeIDE.tsx',import.meta.url),'utf8');
 assert.match(stage,/const desktopIdeUrl = '\/ide\?view=code&from=desktop'/);
 assert.match(stage,/window\.location\.assign\(desktopIdeUrl\)/);
 assert.match(stage,/taskIde'\)\.addEventListener\('click',openIdePage\)/);
 assert.match(ide,/desktopCode = !remoteMode/);
 const focused=ide.split('if (desktopCode) return <section')[1]?.split('return <>')[0];
 assert.ok(focused,'found focused return before the full legacy workspace');
 assert.match(focused,/href="\/\?view=chat" target="_top"/);
 assert.match(focused,/renderSidebar\(\)/);
 assert.match(focused,/setBottomPanel\('terminal'\)/);
 assert.doesNotMatch(focused,/AuraChatPanel|FirstRunGuide|CognitiveWorkspace/);
 assert.match(ide,/desktopCode \? codeWorkspace : canvasDetail/);
});
