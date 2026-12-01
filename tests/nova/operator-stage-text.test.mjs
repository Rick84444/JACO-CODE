// Chat and activity text on the Operator Stage (audit 2026-11-29): raw Markdown, cut error JSON, untimed log spam.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {richSegments,readableEvent,colourTokens,repeatLabel} from '../../runtime/src/lib/stageText.mjs';

const kinds=s=>s.map(x=>[x.kind,x.text]);
test('basic Markdown becomes segments, and HTML stays plain text',()=>{
  assert.deepEqual(kinds(richSegments('**Modell:** kör `advance` nu <img src=x onerror=1>')),
    [['strong','Modell:'],['text',' kör '],['code','advance'],['text',' nu <img src=x onerror=1>']]);
  assert.deepEqual(kinds(richSegments('## Rubrik\nText\n```js\nconst a = 1;\n```\nEfter')),
    [['strong','Rubrik'],['text','\nText\n'],['block','const a = 1;'],['text','Efter']]);
  // Unpaired markers are left as written.
  assert.deepEqual(kinds(richSegments('2 ** 3 och `ensam')),[['text','2 ** 3 och `ensam']]);
});
test('a provider error shows its message and is never cut inside a word',()=>{
  const raw='503 from gemini/models/gemini-3.5-flash: {"error":{"code":503,"message": "This model is currently experiencing high demand. Please try again later.","status":"UNAVAILABLE"}}';
  assert.equal(readableEvent(raw),'503 from gemini/gemini-3.5-flash: This model is currently experiencing high demand. Please try again later.');
  assert.equal(readableEvent('503: {"error":{"message": "This model is currentl'),'503: This model is currentl…');
  const long=readableEvent('word '.repeat(100),40);
  assert.ok(long.length<=40&&long.endsWith('word…'),long);
  assert.equal(readableEvent('plain line'),'plain line');
});
test('a model name stays one token instead of numbers and flags',()=>{
  const line='using qwen2.5:1.5b-instruct-q4_0 --fast in 12 s';
  const tokens=colourTokens(line);
  assert.deepEqual(tokens.filter(t=>t.kind!=='text').map(t=>[t.kind,t.text]),
    [['ident','qwen2.5:1.5b-instruct-q4_0'],['flag','--fast'],['num','12']]);
  assert.equal(tokens.map(t=>t.text).join(''),line);
});
test('the stage page uses the formatter, timestamps activity and marks the chat as a log',()=>{
  const stage=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
  const html=fs.readFileSync(new URL('../../runtime/operator-stage/index.html',import.meta.url),'utf8');
  assert.match(stage,/from '\/vendor\/stageText\.mjs'/);assert.doesNotMatch(stage,/innerHTML\s*=\s*content/);
  assert.match(stage,/t-time/);assert.match(html,/id="log"[^>]*role="log"/);
  assert.equal(repeatLabel(1),'');assert.equal(repeatLabel(3),'×3');
});

// 2026-11-30: panels open large when Aura describes them or the operator asks, the live terminal is always there,
// and a stop is announced.
test('panels can be made large, Aura can open her terminal, live activity is always shown and stops are announced',async()=>{
  const {STAGE_PANELS}=await import('../../runtime/src/lib/workspaceActions.mjs');
  const {createPerformancePlan}=await import('../../runtime/src/lib/auraPerformance.mjs');
  assert.ok(STAGE_PANELS.includes('terminal'));
  assert.deepEqual(createPerformancePlan('[[jaco:focus terminal]]\nHär ser du vad jag kör.').parts[0].cues,[{type:'focus',value:'terminal'}]);
  const stage=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
  const html=fs.readFileSync(new URL('../../runtime/operator-stage/index.html',import.meta.url),'utf8');
  const css=fs.readFileSync(new URL('../../runtime/operator-stage/stage.css',import.meta.url),'utf8');
  assert.match(stage,/dataset\.a = 'expand'/);assert.match(stage,/if \(by === 'aura'\) expand\(/);
  assert.match(stage,/holo\('tools'\)/);assert.match(stage,/announceStop\(text\)/);
  assert.match(html,/id="stageAlert" role="alert" hidden/);assert.match(css,/\.holo\.expanded/);
});
