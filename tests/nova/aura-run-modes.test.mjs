import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AURA_RUN_MODES, initialAuraRunMode, normalizeAuraRunMode, normalizeAuraChatMode, normalizeAuraMissionMode } from '../../runtime/src/lib/auraRunModes.mjs';
import { cognitiveActivationPreview } from '../../runtime/src/lib/auraCognitiveActivation.mjs';
import { buildAuraSeerPrompts } from '../../agents/lib/aura-seer-chat.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = path => fs.readFileSync(root + '/' + path,'utf8');

test('Manual and Planning cannot create a mission; Full Autonomous never represents a grant', () => {
  assert.deepEqual(Object.keys(AURA_RUN_MODES), ['manual', 'planning', 'autonomous']);
  assert.equal(AURA_RUN_MODES.manual.createsMission, false);
  assert.equal(AURA_RUN_MODES.planning.createsMission, false);
  assert.equal(AURA_RUN_MODES.autonomous.createsMission, true);
  assert.equal(AURA_RUN_MODES.autonomous.interactionMode, 'action', 'in Full Autonomous Aura acts in the conversation under her mandate');
  assert.equal(AURA_RUN_MODES.manual.interactionMode, 'question');
  assert.equal(AURA_RUN_MODES.planning.interactionMode, 'planning');
  assert.equal(normalizeAuraRunMode('autonomous').executionMode, 'autonomous');
  assert.throws(() => normalizeAuraRunMode('unlimited'), /AURA_RUN_MODE_UNKNOWN/);
  for (const stored of [undefined, null, 'manual', 'planning', 'autonomous', 'invalid']) {
    assert.equal(initialAuraRunMode(stored), 'autonomous', 'legacy storage cannot downgrade the operator workflow');
  }
  assert.equal(normalizeAuraChatMode('planning'), 'planning');
  assert.equal(normalizeAuraChatMode('question'), 'question');
  assert.equal(normalizeAuraChatMode(undefined), 'action', 'old API clients retain their behavior');
  assert.throws(() => normalizeAuraChatMode('autonomous'), /AURA_CHAT_MODE_UNKNOWN/);
  assert.equal(normalizeAuraMissionMode(undefined), 'legacy');
  assert.equal(normalizeAuraMissionMode('autonomous'), 'autonomous');
  assert.throws(() => normalizeAuraMissionMode('override-all'), /AURA_MISSION_MODE_INVALID/);
});

test('Knowledge activation only includes verified evidence and ACTIVE skill metadata', () => {
  const requests = [];
  const result = cognitiveActivationPreview('fix retry bug', {
    knowledge: {search: (query,opts) => {
      requests.push(['knowledge',query,opts]);
      return [
        {id:'old',purpose:'failed fix',verificationStatus:'STALE',evidenceRefs:['e1']},
        {id:'draft',purpose:'maybe useful',verificationStatus:'UNVERIFIED',evidenceRefs:['e2']},
        {id:'empty',purpose:'unsupported claim',verificationStatus:'VERIFIED',evidenceRefs:[]},
        {id:'confirmed',purpose:'bounded retries',kind:'design',confidence:0.96,verificationStatus:'VERIFIED',evidenceRefs:['receipt-verified']},
      ];
    }},
    skills: {search:(query,opts) => {
      requests.push(['skills',query,opts]);
      return [
        {id:'experimental',status:'CANDIDATE',name:'Unapproved'},
        {id:'retry-v2',status:'ACTIVE',name:'Safe retry',description:'Retries with bounds',version:'1.2.0'},
      ];
    }},
  });
  assert.deepEqual(requests.map(r=>r[0]),['knowledge','skills']);
  assert.equal(result.schema,'jaco.aura.cognitive-activation/v1');
  assert.deepEqual(result.knowledge.map(x=>x.id),['confirmed']);
  assert.deepEqual(result.skills.map(x=>x.id),['retry-v2']);
  assert.equal(result.skills[0].activation,'DISCOVERED_NOT_AUTHORIZED');
  assert.ok(result.skills[0].requires.includes('step_permission'));
  assert.equal(result.permission,'NO_GRANT_PER_STEP_POLICY_REQUIRED');
  assert.ok(!JSON.stringify(result).includes('failed fix'));
  assert.ok(!JSON.stringify(result).includes('experimental'));
});

test('Malformed, empty and unavailable knowledge never become verified or executable', () => {
  assert.deepEqual(cognitiveActivationPreview(''),cognitiveActivationPreview('     '));
  const result = cognitiveActivationPreview('do something', {
    knowledge:{search(){throw Error('KNOWLEDGE_DOWN');}},
    skills:{search(){throw Error('SKILL_INDEX_DOWN');}},
  });
  assert.deepEqual(result.knowledge,[]);
  assert.deepEqual(result.skills,[]);
  assert.equal(result.permission,'NO_GRANT_PER_STEP_POLICY_REQUIRED');
});

test('Planning system instruction survives a completely full RAG budget on all tool rounds', () => {
  const huge = Array.from({length: 8}, (_,i)=>({source:'file-'+i,content:'x'.repeat(6000)}));
  const planning = buildAuraSeerPrompts({message:'Create a rollout plan', chatMode:'planning', ragContext:huge});
  const manual = buildAuraSeerPrompts({message:'Create a rollout plan', chatMode:'manual', ragContext:huge});
  assert.match(planning.system,/RUN_MODE: PLANNING/);
  assert.match(planning.system,/do not create missions/);
  assert.match(manual.system,/RUN_MODE: MANUAL/);
  assert.doesNotMatch(manual.system,/RUN_MODE: PLANNING/);
  assert.equal(planning.user.includes('SOURCE: file-7'),false,'late context is truncated in this reproduction');
  assert.ok(planning.system.length > 1000,'system instruction is not truncated with RAG');
});

test('The GUI is autonomous at startup with a non-interactive status and explicit mission start', () => {
  const gui = read('runtime/src/components/AuraChatPanel.tsx');
  const css = read('runtime/src/cognitive-workspace.css');
  const parent = read('runtime/src/components/JacoAuraComputeIDE.tsx');
  const backend = read('runtime/server.ts');
  assert.match(gui,/<span data-testid="jaco-run-mode-status"/);
  assert.match(gui,/data-run-mode=\{runMode\}/);
  assert.match(gui,/const runMode = initialAuraRunMode\(\)/);
  assert.match(gui,/interactionMode: 'action'/);
  assert.doesNotMatch(gui,/showModePicker|setRunMode|selectRunMode|jaco-run-mode-toggle|jaco:aura:run-mode:v1/);
  assert.match(gui,/jaco-autonomous-active/);
  assert.match(gui,/data-testid="jaco-build-agent-toggle"/);
  assert.match(gui,/data-testid="jaco-build-agent-panel"/);
  assert.match(gui,/data-testid="jaco-build-agent-submit"/);
  assert.match(gui,/x-jaco-operator-token/);
  assert.match(gui,/reportsTo:'aura'/);
  assert.match(gui,/Build Agent is a local UI action in every mode/);
  assert.ok(gui.includes('return ask(); // Conversation remains available; direct mission start is explicit.'));
  assert.match(gui,/data-testid="jaco-chat-send"/);
  assert.match(gui,/data-testid="jaco-start-mission"/);
  assert.ok(gui.includes('onClick={()=>void goal()}'));
  assert.doesNotMatch(gui,/return composeMode/);
  assert.doesNotMatch(gui,/window\.confirm\(tr\([\s\S]{0,160}Full Autonomous/);
  assert.match(css,/@keyframes jaco-autonomous-pulse/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(parent,/executionMode \? \{ executionMode \}/);
  assert.match(backend,/normalizedInteractionMode === 'planning'/);
  assert.match(backend,/planningMode \? '' : userMsg/);
  assert.match(backend,/chatMode: planningMode \? 'planning' : questionMode \? 'manual' : 'action'/);
  assert.doesNotMatch(backend,/jaco:\/\/run-mode\/planning/);
  assert.match(backend,/cognitiveActivationPreview/);
  assert.match(backend,/normalizeAuraMissionMode\(req.body\?\.executionMode\)/);
  assert.match(backend,/app.get\('\/api\/aura\/chat\/cognitive-activation'/);
});

test('The Build Agent operator action uses the existing dedicated organization authentication route', () => {
  const gui = read('runtime/src/components/AuraChatPanel.tsx');
  const org = read('runtime/src/server/connected/agentOrganization.mjs');
  assert.match(gui,/fetch\('\/api\/aura\/organization\/agents'/);
  assert.match(gui,/kind:'planner',providerId:'',model:''/);
  assert.match(gui,/type="password" autoComplete="off"/);
  assert.match(org,/router\.post\('\/agents', handle\(req => \(\{ agent: organization\.createAgent/);
  assert.match(org,/requireMutationAuth\(req, res, next\)/);
  assert.doesNotMatch(gui,/eval\(|new Function|localStorage\.setItem\('agentKey'/);
});

test('Aura chat exposes canonical mission stop without conflating it with response cancellation', () => {
  const gui = read('runtime/src/components/AuraChatPanel.tsx');
  const parent = read('runtime/src/components/JacoAuraComputeIDE.tsx');
  const server = read('runtime/server.ts');
  assert.ok(gui.includes('onCancelMission?: (id: string) => Promise<void>'));
  assert.ok(gui.includes('onClick={()=>void stopCurrentMission(currentMission.id)}'));
  assert.ok(gui.includes('await onCancelMission(id)'));
  assert.ok(gui.includes('requestRef.current?.abort()'));
  assert.ok(parent.includes('onCancelMission={cancelMission}'));
  assert.ok(server.includes("app.post('/api/aura/workbench/missions/:id/cancel'"));
  assert.ok(!gui.includes('Starta ett varaktigt SEER/Nova-uppdrag'));
});

test('Aura steering uses the existing operator UI and mission runtime without model relays',()=>{
  const gui=read('runtime/src/components/AuraChatPanel.tsx');
  const parent=read('runtime/src/components/JacoAuraComputeIDE.tsx');
  const server=read('runtime/server.ts');
  const control=read('runtime/src/server/connected/novaMissionControl.mjs');
  assert.ok(gui.includes('data-testid="jaco-steer-mission"'));
  assert.ok(gui.includes('await onSteerMission(id, instruction, crypto.randomUUID())'));
  assert.ok(parent.includes('onSteerMission={steerMission}'));
  assert.ok(server.includes("app.post('/api/aura/workbench/missions/:id/steer', requireLocalUi"));
  assert.ok(control.includes("this.bus.event('NOVA_OPERATOR_STEER'"));
  assert.ok(control.includes("throw new Error('NOVA_STEER_STALE')"));
  assert.ok(!server.includes("app.post('/api/connected/nova/missions/:id/steer'"));
});

test('explicit conversation controls stop or steer only named durable work and never reinterpret questions', async () => {
  const { parseAuraMissionCommand } = await import('../../runtime/src/lib/auraChatCommands.mjs');
  assert.deepEqual(parseAuraMissionCommand('Stoppa uppdraget'),{kind:'stop'});
  assert.deepEqual(parseAuraMissionCommand('Stop current mission'),{kind:'stop'});
  assert.deepEqual(parseAuraMissionCommand('Ändra uppdraget: Använd endast läsverktyg'),{kind:'steer',instruction:'Använd endast läsverktyg'});
  for(const question of ['Hur stoppar jag uppdraget?','Kan du ändra uppdraget?','Gör så här istället','Stoppa alla jobb','Ändra uppdraget: ']) {
    assert.equal(parseAuraMissionCommand(question),null,question);
  }
  const gui=read('runtime/src/components/AuraChatPanel.tsx');
  assert.ok(gui.includes('parseAuraMissionCommand(text)'));
  assert.ok(gui.includes('await onCancelMission(active.id)'));
  assert.ok(gui.includes('await onSteerMission(active.id,controlCommand.instruction,crypto.randomUUID())'));
  assert.ok(gui.includes('candidates.length>1'));
});

test('chat lifecycle accepts explicit start pause resume and targeted cancellation', async () => {
  const {parseAuraMissionCommand}=await import('../../runtime/src/lib/auraChatCommands.mjs');
  assert.deepEqual(parseAuraMissionCommand('Aura, starta nytt uppdrag: verifiera OAuth'),{kind:'start',goal:'verifiera OAuth'});
  assert.deepEqual(parseAuraMissionCommand('Pausa uppdraget'),{kind:'pause'});
  assert.deepEqual(parseAuraMissionCommand('Återuppta uppdraget: mission-123'),{kind:'resume',target:'mission-123'});
  assert.deepEqual(parseAuraMissionCommand('Avsluta uppdrag: OAuth'),{kind:'stop',target:'OAuth'});
  assert.equal(parseAuraMissionCommand('Ska vi pausa uppdraget?'),null);
  assert.equal(parseAuraMissionCommand('Starta uppdrag: '),null);
});

test('unknown outcome cancellation requires explicit operator command and retains evidence', async () => {
  const {parseAuraMissionCommand}=await import('../../runtime/src/lib/auraChatCommands.mjs');
  assert.deepEqual(parseAuraMissionCommand('Radera uppdragen med okända utfall'),{kind:'stop-uncertain'});
  assert.equal(parseAuraMissionCommand('Ska vi radera uppdragen med okända utfall?'),null);
  assert.equal(parseAuraMissionCommand('Radera alla uppdrag'),null);
});
