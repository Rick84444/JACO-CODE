import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { needsFor } from '../../agents/lib/capability-needs.mjs';
import { createPlanComments, planView } from '../../runtime/src/server/connected/auraPlan.mjs';

test('each step shows what it needs, and what leaves the computer or touches money needs approval', () => {
  const kinds = s => needsFor(s, { language: 'sv' }).map(n => n.kind + (n.approval ? '!' : ''));
  assert.deepEqual(kinds('Undersök trender inom lokala AI-verktyg'), ['research', 'skill']);
  assert.ok(kinds('Skapa ett konto på plattformen och publicera ett inlägg').includes('account!'));
  assert.ok(kinds('Skapa ett konto på plattformen och publicera ett inlägg').includes('publish!'));
  assert.ok(kinds('Sätt ett pris och ta betalt med Stripe').includes('payment!'));
  assert.ok(kinds('Bygg en webbsida för bageriet').includes('code'));
  assert.ok(needsFor('Bygg en webbsida för bageriet').some(n => n.kind === 'skill' && n.id === 'build-web-page'));
});

test('the plan view gives the final goal, each step in the chosen language with needs, progress, changes and comments', () => {
  const graph = { id: 'g1', title: 'Fler användare', objective: 'Få 100 användare att prova JACO', status: 'ACTIVE',
    nodes: [
      { key: 'research', title: 'Undersök var målgruppen finns', objective: 'Sök efter forum och trender', status: 'VERIFIED', dependencies: [] },
      { key: 'account', title: 'Skapa konto', objective: 'Registrera ett konto för Aura på plattformen', status: 'READY', dependencies: ['research'] },
      { key: 'old', title: 'Gammal idé', objective: 'Annonsera', status: 'SUPERSEDED', dependencies: [] },
    ],
    replans: [{ created_at: 1794000000, reason: 'Annonser når inte utvecklare', failed_node_key: 'old', replacement_node_key: 'research' }] };
  const v = planView(graph, { language: 'sv', comments: [{ graphId: 'g1', nodeKey: 'account', text: 'Använd jacocode-adressen' }, { graphId: 'g1', nodeKey: null, text: 'Fokusera på Sverige först' }] });
  assert.equal(v.objective, 'Få 100 användare att prova JACO');
  assert.deepEqual(v.progress, { done: 1, total: 2 });
  assert.equal(v.nodes[0].statusText, 'Klart');
  assert.equal(v.nodes[1].statusText, 'Redo');
  assert.ok(v.needsApproval.some(n => n.kind === 'account'));
  assert.equal(v.nodes[1].comments[0].text, 'Använd jacocode-adressen');
  assert.equal(v.comments[0].text, 'Fokusera på Sverige först');
  assert.equal(v.changes[0].reason, 'Annonser når inte utvecklare');
  assert.match(v.changes[0].at, /^20\d\d-/);
});

test('comments are kept per plan and step, and an empty or missing one is refused', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-'));
  try {
    const c = createPlanComments({ file: path.join(d, 'comments.json') });
    c.add({ graphId: 'g1', text: 'Fokusera på Sverige först' });
    c.add({ graphId: 'g1', nodeKey: 'account', text: 'Använd jacocode-adressen' });
    c.add({ graphId: 'g2', text: 'Annat mål' });
    assert.equal(c.list('g1').length, 2);
    assert.throws(() => c.add({ graphId: 'g1', text: ' ' }), /PLAN_COMMENT_TEXT_INVALID/);
    assert.throws(() => c.add({ text: 'utan plan' }), /PLAN_COMMENT_GRAPH_REQUIRED/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('a step of a plan is told to keep the final goal in view and replan when it does not lead there', async () => {
  const { agentSystemFor, PLAN_RULE } = await import('../../agents/hands-off-agent.mjs');
  assert.ok(agentSystemFor(['web-fetch'], 'win32', true, 'sv').includes(PLAN_RULE));
  assert.match(PLAN_RULE, /request_replan/);
  assert.match(PLAN_RULE, /operator's comments on the plan/);
});

test('each need shows whether Aura has it, lacks it or needs approval, and Aura says in her own words what she lacks', async () => {
  const { needStatus, gapSummary } = await import('../../runtime/src/server/connected/auraPlan.mjs');
  const available = { tasks: new Set(['web-fetch', 'repo-write']), skills: new Set(['web-research']), payments: false };
  assert.equal(needStatus({ kind: 'research' }, available), 'have');
  assert.equal(needStatus({ kind: 'browser' }, available), 'missing');
  assert.equal(needStatus({ kind: 'account' }, available), 'approval');
  assert.equal(needStatus({ kind: 'helpers' }, available), 'missing', 'an enabled worker is not proof of a helper run');
  assert.equal(needStatus({ kind: 'helpers' }, { ...available, helpersVerified: true }), 'have');
  assert.equal(needStatus({ kind: 'skill', id: 'build-web-page' }, available), 'missing');
  assert.equal(needStatus({ kind: 'skill', id: 'web-research' }, available), 'have');
  assert.equal(needStatus({ kind: 'payment' }, available), 'missing');
  const graph = { id: 'g', title: 'T', objective: 'Sälj digitala mallar', status: 'ACTIVE', nodes: [
    { key: 'a', title: 'Bygg en webbsida för mallarna', objective: 'Bygg sidan', status: 'READY', dependencies: [] },
    { key: 'b', title: 'Ta betalt', objective: 'Sätt ett pris och ta betalt', status: 'BLOCKED', dependencies: ['a'] },
  ] };
  const v = planView(graph, { language: 'sv', available });
  assert.match(v.abilities.text, /^Jag har gått igenom målet och mina förmågor\. Det här saknar jag än:/);
  assert.match(v.abilities.text, /build-web-page/);
  assert.match(v.abilities.text, /betalkoppling/);
  const ok = gapSummary([{ needs: [{ kind: 'research', state: 'have' }] }], 'sv');
  assert.deepEqual(ok.missing, []);
  assert.match(ok.text, /^Planens funktioner är aktiverade/);
  assert.equal(planView(graph, { language: 'sv' }).abilities, null, 'without knowing what is available, nothing is claimed');
});

test('Aura uses no emoji: not in her chat, not on the plan board, not in the beginner guide or the skills she follows', async () => {
  const fs = await import('node:fs');
  const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2705}]/u;
  for (const f of ['runtime/src/components/StrategyBoard.tsx', 'runtime/src/components/FirstRunGuide.tsx', 'runtime/src/components/RoutinesPanel.tsx', 'runtime/src/server/connected/auraPlan.mjs', 'agents/lib/capability-needs.mjs', 'skills/build-web-page/SKILL.md', 'skills/fix-a-bug/SKILL.md'])
    assert.doesNotMatch(fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'), EMOJI, f);
  const { buildAuraSeerPrompts } = await import('../../agents/lib/aura-seer-chat.mjs');
  assert.match(buildAuraSeerPrompts({ message: 'hej' }).system, /Never use emoji/);
});

test('a chat event of a plan step carries the plan id so the chat can open the blueprint; a bad id is dropped', async () => {
  const { toCognitiveEvent } = await import('../../runtime/src/lib/cognitiveEvents.mjs');
  const at = new Date().toISOString();
  assert.equal(toCognitiveEvent({ type: 'MISSION_CREATED', payload: { goal: 'Bygg' }, at, id: 'e1' }, { planId: 'mw6es86z-xvlm8' }).planId, 'mw6es86z-xvlm8');
  assert.equal(toCognitiveEvent({ type: 'MISSION_CREATED', payload: { goal: 'Bygg' }, at, id: 'e2' }, { planId: '"><script>' }).planId, null);
});

test('Aura notes are kept apart from the operator comments', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-'));
  try {
    const c = createPlanComments({ file: path.join(d, 'c.json') });
    assert.equal(c.add({ graphId: 'g', nodeKey: 'a', text: 'Hittade tre forum', author: 'aura' }).author, 'aura');
    assert.equal(c.add({ graphId: 'g', text: 'Human note', author: 'operator' }).author, 'operator');
    assert.equal(c.add({ graphId: 'g', text: 'Bra', author: 'something-else' }).author, 'unknown');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});


test('Intuition is anchored to the operator goal even when SEER chooses a narrower strategic subgoal', () => {
  const graph = {id:'g2',title:'Build gateway',objective:'Prepare authentication adapter',status:'ACTIVE',
    policy:{intuition_id:'operator-goal-10',intuition_statement:'Deliver a full autonomous enterprise agent'},
    nodes:[{key:'build',title:'Build adapter',objective:'Code adapter',status:'VERIFIED',
      evidence_refs:['bus:receipt-83','git:commit-34'],dependencies:[],updated_at:1794000000}],
  };
  const view=planView(graph,{language:'en'});
  assert.equal(view.intuition,'Deliver a full autonomous enterprise agent');
  assert.equal(view.intuitionId,'operator-goal-10');
  assert.equal(view.objective,'Prepare authentication adapter');
  assert.deepEqual(view.nodes[0].evidenceRefs,['bus:receipt-83','git:commit-34']);
  assert.equal(view.nodes[0].updatedAt,1794000000);
  // No bogus receipt, even for nodes which SEER reports as complete.
  assert.deepEqual(planView({...graph,nodes:[{...graph.nodes[0],evidence_refs:[]}]}).nodes[0].evidenceRefs,[]);
});

test('Project-mode graph retains the operator-selected intuition through decomposition and replan', async () => {
  const {projectGoalGraph}=await import('../../gateway/src/seer-project.mjs');
  const projectRoot = process.platform === 'win32' ? 'C:\\JACO\\Project' : '/tmp/JACO-Project';
  const goal={id:'operator-goal',statement:'Build a robust API gateway',project_root:projectRoot};
  const g=projectGoalGraph(goal);
  assert.equal(g.policy.intuition_id,goal.id);
  assert.equal(g.policy.intuition_statement,goal.statement);
  assert.equal(g.objective,goal.statement);
  assert.equal(g.policy.strategic_goal_id,goal.id);
  assert.equal(g.nodes.length,1,'existing project graph must not fabricate model-derived steps');
});

test('an API need is had only when an MCP tool is observed answering, and missing when one failed', async () => {
  const { needStatus } = await import('../../runtime/src/server/connected/auraPlan.mjs');
  assert.equal(needStatus({ kind: 'api' }, { tasks: new Set() }), 'missing');
  assert.equal(needStatus({ kind: 'api' }, { observed: { usable: ['web-fetch'], blocked: [] } }), 'missing', 'a built-in task is not a service connection');
  assert.equal(needStatus({ kind: 'api' }, { observed: { usable: ['mcp:git.git_log'], blocked: [] } }), 'have');
  assert.equal(needStatus({ kind: 'api' }, { observed: { usable: ['mcp:git.git_log'], blocked: [{ tool: 'mcp:git.git_push' }] } }), 'missing', 'one observed failure is reported, not hidden');
});

test('a goal that has ended asks for no approval, and a cancelled goal cancels the steps that were still open', () => {
  const csv = { id: 'g-csv', title: 'Fraktklar CSV', objective: 'Make the freight CSV and test it locally with the price column', status: 'VERIFIED',
    nodes: [
      { key: 'a', title: 'Write the CSV exporter', objective: 'Export orders with a price column', status: 'VERIFIED' },
      { key: 'b', title: 'Sell nothing: test locally', objective: 'Run the local CSV test', status: 'VERIFIED' },
    ] };
  const done = planView(csv, { language: 'en' });
  assert.deepEqual(done.needsApproval, [], 'a verified goal has nothing waiting for approval');
  assert.ok(!needsFor('Export orders with a price column').some(n => n.kind === 'payment'), 'a price column is not a payment');
  assert.ok(needsFor('Take payment with Stripe').some(n => n.kind === 'payment' && n.approval));

  const live = planView({ ...csv, status: 'ACTIVE', nodes: [{ key: 'p', title: 'Take payment with Stripe', objective: '', status: 'READY' }] }, { language: 'en' });
  assert.ok(live.needsApproval.some(n => n.kind === 'payment'), 'an open step still asks');
  const finishedStepOnly = planView({ ...csv, status: 'ACTIVE', nodes: [{ key: 'p', title: 'Take payment with Stripe', objective: '', status: 'VERIFIED' }, { key: 'q', title: 'Write notes', objective: '', status: 'READY' }] }, { language: 'en' });
  assert.deepEqual(finishedStepOnly.needsApproval, [], 'a finished step has had its approval');

  const cancelled = planView({ id: 'g-cap', title: 'Capital Mission 001', objective: 'x', status: 'CANCELLED',
    nodes: [{ key: 'a', title: 'Run', objective: '', status: 'RUNNING' }, { key: 'b', title: 'Done before', objective: '', status: 'VERIFIED', evidence_refs: ['r1'] }, { key: 'c', title: 'Old', objective: '', status: 'SUPERSEDED' }] }, { language: 'en' });
  assert.deepEqual(cancelled.nodes.map(n => n.status), ['CANCELLED', 'VERIFIED', 'SUPERSEDED']);
  assert.equal(cancelled.nodes[0].statusText, 'Cancelled');
  assert.deepEqual(cancelled.progress, { done: 1, total: 1 });
  assert.deepEqual(cancelled.needsApproval, []);
});

test('a plan too large for Link returns a bounded summary with goal ids and receipts, not LOCAL_RESPONSE_TOO_LARGE', async () => {
  const { boundPlanResponse, MAX_RESPONSE_BYTES } = await import('../../site/jacocode.com/link-protocol.mjs');
  const big = 'å'.repeat(4000);
  const plans = Array.from({ length: 10 }, (_, g) => ({
    id: 'graph-' + g, strategicGoalId: 'goal-' + g, title: 'Goal ' + g + big, objective: big, status: 'ACTIVE',
    progress: { done: 5, total: 80 }, needsApproval: [{ kind: 'account', label: big }],
    nodes: Array.from({ length: 80 }, (_, i) => ({
      key: 'n' + i, title: 'Step ' + i + big, objective: big,
      status: i < 5 ? 'VERIFIED' : i === 5 ? 'FAILED' : 'READY', statusText: 'x',
      dependencies: ['n0'], missionId: 'm-' + g + '-' + i, failure: i === 5 ? big : null,
      evidenceRefs: i < 5 ? ['receipt-' + g + '-' + i] : [], updatedAt: '2026-12-15T00:00:00Z',
      needs: [{ kind: 'code', label: big }], comments: [{ text: big }],
    })),
    comments: [{ text: big }], changes: [{ reason: big }],
  }));
  const body = { success: true, plans };
  const before = Buffer.byteLength(JSON.stringify(body));
  assert.ok(before > MAX_RESPONSE_BYTES, 'the fixture really is too large: ' + before);
  const summary = boundPlanResponse(body);
  const after = Buffer.byteLength(JSON.stringify(summary));
  assert.ok(after <= MAX_RESPONSE_BYTES, `summary fits the Link limit: ${before} -> ${after} bytes`);
  assert.equal(summary.truncated, true);
  assert.equal(summary.truncation.reason, 'LOCAL_RESPONSE_TOO_LARGE');
  assert.equal(summary.truncation.originalBytes, before);
  assert.deepEqual(summary.plans.map(p => p.id), plans.map(p => p.id), 'every goal id survives');
  assert.deepEqual(summary.plans.map(p => p.strategicGoalId), plans.map(p => p.strategicGoalId));
  const receipts = summary.plans.flatMap(p => p.nodes.flatMap(n => n.evidenceRefs));
  assert.equal(receipts.length, 50, 'every verified receipt survives');
  assert.ok(receipts.includes('receipt-9-4'));
  assert.ok(summary.plans.every(p => p.nodes.some(n => n.status === 'FAILED')), 'the failure step survives');
  assert.ok(summary.plans.every(p => p.nodesNotShown > 0), 'omitted steps are counted, not hidden');
  assert.equal(boundPlanResponse({ success: true, plans: [] }).truncated, undefined, 'a small plan is unchanged');
  assert.equal(boundPlanResponse({ nope: true }), null, 'a non-plan body still fails closed');
});
