// An income goal is achieved by settled money, not by finished steps. Covers both owners of a root goal's
// status: the SEER mission graph and the runtime Gameboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as evidence from '../../agents/lib/effect-evidence.mjs';
import { createMissionGraph } from '../src/seer-mission-graph.mjs';
import { createScheduledAgentBoard } from '../../runtime/src/server/connected/scheduledAgentBoard.mjs';
import { planView } from '../../runtime/src/server/connected/auraPlan.mjs';

const INCOME_GOAL = 'vill att du aktivt börjar jobba för vår första inkomst';
const START = 1_700_000_000;

function graphFixture(options = {}) {
  const db = new DatabaseSync(':memory:');
  let seq = 0, clock = START;
  const events = [];
  const graphs = createMissionGraph({ db, uid: () => `id-${++seq}`, now: () => ++clock, emit: (type, payload) => events.push({ type, payload }), ...options });
  return { db, graphs, events };
}

// The observed sequence: two failed steps, two replans, and an unrelated replacement that verifies.
function replanAndFinish(graphs, objective, policy = {}) {
  const { id } = graphs.create({ title: objective, objective, policy: { intuition_statement: objective, ...policy },
    nodes: [{ key: 'sell', title: 'Find a paying customer', objective: 'Get one external customer to pay' }] });
  let key = 'sell';
  for (const [next, title] of [['pivot-1', 'Pivot to outreach'], ['pivot-2', 'Pivot to Repository Audit and Value Extraction']]) {
    graphs.fail(id, key, { reason: 'NOVA_KNOWN_FAILURE:no channel' });
    graphs.replan(id, { failed_key: key, replacement: { key: next, title, objective: 'Audit the repository' } });
    key = next;
  }
  graphs.bindNova(id, key, 'nova-1');
  graphs.running(id, key, 'nova-1');
  return graphs.verify(id, key, { verified: true, evidence_refs: ['nova:nova-1:receipt:repo-read'] });
}

function boardFixture(options = {}) {
  let clock = START, seq = 0;
  const events = [];
  const board = createScheduledAgentBoard({ db: new DatabaseSync(':memory:'), now: () => clock, uid: () => `id-${++seq}`,
    token: () => `token-${++seq}`, onChange: event => events.push(event), ...options });
  return { board, events, tick: seconds => { clock += seconds; } };
}

function finishMission(board, input) {
  const created = board.createMission({ title: input.objective.slice(0, 60), source: 'seer-planner',
    moves: [{ key: 'audit', title: 'Pivot to Repository Audit and Value Extraction', objective: 'Audit the repository' }], ...input });
  const first = board.activate({ agent: 'computer:nova' });
  board.fail(first.assignment.id, { token: first.lease.token, reason: 'NOVA_REPLAN_REQUEST:{}' });
  board.retryMove(created.id, 'audit', { objective: 'Audit something else' });
  const second = board.activate({ agent: 'computer:nova' });
  return board.submit(second.assignment.id, { token: second.lease.token, verified: true, evidence_refs: ['nova:m:receipt:repo-read'] }).mission;
}

const charge = (over = {}) => ({ id: 'ch_1', amount: 499, currency: 'SEK', status: 'succeeded', paid: true, refunded: false,
  created: new Date((START + 100) * 1000).toISOString(), ...over });
const snapshot = (charges, over = {}) => ({ configured: true, mode: 'live', recentCharges: charges, ...over });

test('mission graph: income goal with verified unrelated replacement is not VERIFIED', () => {
  const { db, graphs, events } = graphFixture();
  try {
    const graph = replanAndFinish(graphs, INCOME_GOAL);
    assert.equal(graph.status, 'ACTIVE');
    assert.equal(graph.policy.completion_blocker, 'INCOME_NOT_OBSERVED');
    assert.equal(graphs.get(graph.id).status, 'ACTIVE');
    assert.equal(events.filter(event => event.type === 'mission_graph.income_not_observed').length, 1);
    const view = planView(graphs.get(graph.id));
    assert.deepEqual(view.progress, { done: 1, total: 1 });
    assert.equal(view.reason, 'INCOME_NOT_OBSERVED');
  } finally { db.close(); }
});

test('mission graph: the operator goal decides, not a rewritten graph objective', () => {
  const { db, graphs } = graphFixture();
  try {
    assert.equal(replanAndFinish(graphs, 'Audit the repository', { intuition_statement: INCOME_GOAL }).status, 'ACTIVE');
  } finally { db.close(); }
});

test('mission graph: explicit verified_paid_outcome criterion of the goal is honoured', () => {
  const { db, graphs } = graphFixture({ goalCriteria: id => id === 'goal-paid' ? { verified_paid_outcome: true } : null });
  try {
    assert.equal(replanAndFinish(graphs, 'Deliver the service end to end', { strategic_goal_id: 'goal-paid' }).status, 'ACTIVE');
  } finally { db.close(); }
});

test('mission graph: ordinary goals that mention money still verify', () => {
  for (const objective of ['fix the payment page', 'analysera priser', 'Migrate authentication']) {
    const { db, graphs } = graphFixture();
    try {
      const graph = replanAndFinish(graphs, objective);
      assert.equal(graph.status, 'VERIFIED', objective);
      assert.equal(graph.policy.completion_blocker, undefined);
      assert.equal(planView(graph).reason, undefined);
    } finally { db.close(); }
  }
});

test('mission graph: an already stored VERIFIED income goal is not rewritten', () => {
  const { db, graphs } = graphFixture();
  try {
    const graph = replanAndFinish(graphs, INCOME_GOAL);
    db.prepare("UPDATE mission_graphs SET status='VERIFIED' WHERE id=?").run(graph.id);
    assert.equal(graphs.get(graph.id).status, 'VERIFIED');
  } finally { db.close(); }
});

test('gameboard: income goal with verified unrelated move is not VERIFIED', () => {
  const { board, events } = boardFixture();
  const mission = finishMission(board, { objective: 'Secure value', intuition: INCOME_GOAL });
  assert.equal(mission.status, 'ACTIVE');
  assert.equal(mission.reason, 'INCOME_NOT_OBSERVED');
  assert.equal(board.view().missions[0].status, 'ACTIVE');
  assert.equal(events.filter(event => event.type === 'mission.income_not_observed').length, 1);
});

test('gameboard: a settled live payment after the goal started verifies it and is recorded', () => {
  let current = null;
  const { board } = boardFixture({ paymentSnapshot: () => current });
  const open = finishMission(board, { id: 'goal:1', objective: INCOME_GOAL });
  assert.equal(open.status, 'ACTIVE');
  current = snapshot([charge()]);
  const paid = board.mission('goal:1');
  assert.equal(paid.status, 'VERIFIED');
  assert.deepEqual(paid.outcome_evidence, ['stripe:charge:ch_1']);
  assert.equal(paid.reason, undefined);
  current = null;
  assert.equal(board.mission('goal:1').status, 'VERIFIED');
});

test('gameboard: test-mode, old, unpaid or refunded charges are not income', () => {
  const rejected = [
    snapshot([charge()], { mode: 'test' }),
    snapshot([charge()], { mode: 'unknown' }),
    snapshot([charge()], { error: 'STRIPE_401' }),
    snapshot([charge({ created: new Date((START - 100) * 1000).toISOString() })]),
    snapshot([charge({ status: 'pending', paid: false })]),
    snapshot([charge({ status: 'failed', paid: false })]),
    snapshot([charge({ refunded: true })]),
    snapshot([charge({ amount: 0 })]),
    { configured: false, mode: 'missing' },
  ];
  for (const value of rejected) {
    const { board } = boardFixture({ paymentSnapshot: () => value });
    assert.equal(finishMission(board, { objective: INCOME_GOAL }).status, 'ACTIVE', JSON.stringify(value));
  }
});

test('gameboard: explicit criterion applies and survives, ordinary goals verify', () => {
  const { board } = boardFixture();
  assert.equal(finishMission(board, { id: 'a', objective: 'Deliver the service', success_criteria: { verified_paid_outcome: true } }).status, 'ACTIVE');
  const other = boardFixture().board;
  assert.equal(finishMission(other, { objective: 'fix the payment page' }).status, 'VERIFIED');
});

test('gameboard: an already stored VERIFIED income mission is not rewritten', () => {
  const db = new DatabaseSync(':memory:');
  const board = createScheduledAgentBoard({ db });
  finishMission(board, { id: 'old', objective: INCOME_GOAL });
  db.prepare("UPDATE board_missions SET status='VERIFIED' WHERE id='old'").run();
  assert.equal(board.mission('old').status, 'VERIFIED');
});

test('income classifier: objectives to earn or receive money (sv, en)', () => {
  const income = [
    INCOME_GOAL,
    'Tjäna våra första pengar',
    'Vi ska börja tjäna pengar',
    'Skapa intäkter till JACO',
    'Skaffa vår första betalande kund',
    'Dra in pengar den här månaden',
    'Hej. Jag vill att du jobbar mot vår första försäljning.',
    'Vår första inkomst',
    'Earn our first income',
    'start making money',
    'Make our first sale',
    'make a sale this week',
    'I want you to get our first paying customer',
    'Generate real revenue from the product',
    'Get us paid',
    'Get our first income',
    'Land our first paying client',
    'Start working on our first income',
    'Jag vill tjäna pengar med JACO',
    'Hjälp mig att få våra första intäkter',
    'Se till att vi får vår första betalande kund',
    'Sälj vår första licens',
    'Monetize JACO',
    'Bygg en tjänst och tjäna våra första pengar',
  ];
  for (const statement of income) assert.equal(evidence.requiresSettledPayment(statement), true, statement);
});

test('income classifier: mentioning money, prices or payment code is not an income objective', () => {
  const ordinary = [
    'fix the payment page',
    'analysera priser',
    'Fixa betalningssidan',
    'Få betalningen att fungera i kassan',
    'Bygg en sida som visar vår första inkomst',
    'Analysera hur vi kan tjäna pengar',
    'Skriv en plan för att skapa intäkter',
    'Skapa en rapport över våra intäkter',
    'Generera försäljningsrapporten',
    'Add a revenue chart to the dashboard',
    'Fix the bug where first sale is not shown',
    'Write tests for the make money flow',
    'Research how to earn money with open source',
    'Explain how to generate revenue',
    'Make the price list sortable',
    'Get the payment provider logo to load',
    'Make sure the sales tax is calculated correctly',
    'Check revenue',
    'Refactor the income model',
    'Migrate authentication',
    'Fixa så att kunder kan få betalt via Swish',
    'Build an app so users can earn money',
    'Users should get paid automatically when a task finishes',
    'Make sure users get paid',
    'Ensure the invoice export works before we get paid',
    'Implement payouts so sellers get paid',
    'Visa intäkter i dashboarden',
    'Kontrollera att vi inte tjänar pengar på gratisplanen',
    'Stop us from making money on refunds',
    'Sätt upp stripe',
    '',
  ];
  for (const statement of ordinary) assert.equal(evidence.requiresSettledPayment(statement), false, statement);
});

test('gameboard: a database from before this change keeps its VERIFIED mission and gates open ones', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE board_missions (id TEXT PRIMARY KEY, title TEXT NOT NULL, objective TEXT NOT NULL, intuition TEXT,
    source TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  db.prepare("INSERT INTO board_missions VALUES('stored','t',?,NULL,'operator','VERIFIED',?,?)").run(INCOME_GOAL, START, START);
  const board = createScheduledAgentBoard({ db });
  assert.equal(board.mission('stored').status, 'VERIFIED');
  assert.equal(finishMission(board, { id: 'new', objective: INCOME_GOAL }).status, 'ACTIVE');
});
