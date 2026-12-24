import test from 'node:test';
import assert from 'node:assert/strict';
import { createGithubNovaControlInbox } from '../../agents/lib/github-control-inbox.mjs';

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return body == null ? '' : JSON.stringify(body); },
  };
}

test('GitHub control accepts an owner command and creates one durable Nova mission', async () => {
  const calls = [];
  const missions = new Map();
  const client = {
    async create(input) {
      calls.push(['create', input]);
      const mission = { id: 'mission-1', status: 'ACTIVE', phase: 'READY', turn: 0, failures: 0, receipts: [] };
      missions.set(mission.id, mission);
      return mission;
    },
    async get(id) { return missions.get(id); },
    async resolve() { throw new Error('unexpected'); },
  };

  const fetchImpl = async (url, options = {}) => {
    const method = options.method || 'GET';
    if (method === 'GET' && url.includes('/issues?')) {
      return response(200, [{
        number: 42,
        title: '[JACO NOVA] test command',
        user: { login: 'Rick84444' },
        body: '<!-- jaco-nova-control:v1 -->\n\`\`\`json\n' + JSON.stringify({
          schema: 'jaco.nova-control/v1',
          commandId: 'chatgpt-test-001',
          op: 'mission.create',
          goal: 'inspect repository state',
          allowedTasks: ['repo-list', 'repo-read', 'git-status'],
        }) + '\n\`\`\`',
      }]);
    }
    if (method === 'POST' && url.endsWith('/issues/42/comments')) return response(201, { id: 9001 });
    throw new Error('unexpected fetch ' + method + ' ' + url);
  };

  const inbox = createGithubNovaControlInbox({
    missionClient: client,
    fetchImpl,
    repo: 'Rick84444/jaco-code',
    token: 'token',
    actor: 'Rick84444',
    pollMs: 5000,
  });
  const state = {};
  const first = await inbox.poll(state, { force: true });
  assert.equal(first.accepted.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].source, 'github-control');
  assert.equal(calls[0][1].executor, 'nova');
  assert.match(calls[0][1].idempotencyKey, /#42:chatgpt-test-001$/);

  const second = await inbox.poll(state, { force: true });
  assert.equal(second.accepted.length, 0);
  assert.equal(calls.length, 1);
});

test('GitHub control ignores commands not authored by the configured operator', async () => {
  const client = {
    async create() { throw new Error('must not execute'); },
    async get() { throw new Error('must not execute'); },
    async resolve() { throw new Error('must not execute'); },
  };
  const fetchImpl = async url => {
    if (url.includes('/issues?')) {
      return response(200, [{
        number: 7,
        title: '[JACO NOVA] hostile',
        user: { login: 'someone-else' },
        body: '<!-- jaco-nova-control:v1 -->\n{}',
      }]);
    }
    throw new Error('unexpected');
  };
  const inbox = createGithubNovaControlInbox({
    missionClient: client,
    fetchImpl,
    repo: 'Rick84444/jaco-code',
    token: 'token',
    actor: 'Rick84444',
  });
  const result = await inbox.poll({}, { force: true });
  assert.deepEqual(result.accepted, []);
});

test('GitHub control can resolve a mission but cannot authorize spend', async () => {
  const resolved = [];
  const client = {
    async create() { throw new Error('unexpected'); },
    async get(id) { return { id, status: 'ACTIVE', phase: 'READY', turn: 3, failures: 0, receipts: [] }; },
    async resolve(id, input) {
      resolved.push({ id, input });
      return { id, status: 'ACTIVE', phase: 'READY', turn: 3, failures: 0, receipts: [] };
    },
  };
  let issueMode = 'valid';
  const comments = [];
  const fetchImpl = async (url, options = {}) => {
    const method = options.method || 'GET';
    if (method === 'GET' && url.includes('/issues?')) {
      const payload = issueMode === 'valid'
        ? { schema: 'jaco.nova-control/v1', commandId: 'chatgpt-resolve-001', op: 'mission.resolve', missionId: 'mission-9', decision: 'resume', note: 'continue after inspection' }
        : { schema: 'jaco.nova-control/v1', commandId: 'chatgpt-resolve-002', op: 'mission.resolve', missionId: 'mission-9', decision: 'resume', note: '[approve-spend] pay it' };
      return response(200, [{ number: issueMode === 'valid' ? 8 : 9, title: '[JACO NOVA] resolve', user: { login: 'Rick84444' }, body: '<!-- jaco-nova-control:v1 -->\n\`\`\`json\n' + JSON.stringify(payload) + '\n\`\`\`' }]);
    }
    if (method === 'POST' && url.includes('/comments')) {
      comments.push(JSON.parse(options.body).body);
      return response(201, { id: issueMode === 'valid' ? 8001 : 9001 });
    }
    if (method === 'PATCH' && url.includes('/issues/9')) return response(200, {});
    if (method === 'PATCH' && url.includes('/issues/comments/8001')) return response(200, {});
    throw new Error('unexpected fetch ' + method + ' ' + url);
  };

  const inbox = createGithubNovaControlInbox({
    missionClient: client,
    fetchImpl,
    repo: 'Rick84444/jaco-code',
    token: 'token',
    actor: 'Rick84444',
  });
  const state = {};
  await inbox.poll(state, { force: true });
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].id, 'mission-9');
  assert.match(resolved[0].input.note, /^github-control:/);

  issueMode = 'spend';
  await inbox.poll(state, { force: true });
  assert.equal(resolved.length, 1);
  assert.equal(comments.some(body => body.includes('SPEND_APPROVAL_NOT_ALLOWED')), true);
});

test('tracked GitHub control issue is updated from local durable mission state', async () => {
  const mission = { id: 'mission-2', status: 'DONE', phase: 'CLOSED', turn: 4, failures: 0, receipts: [{}, {}] };
  const patched = [];
  const client = {
    async create() { throw new Error('unexpected'); },
    async get() { return mission; },
    async resolve() { throw new Error('unexpected'); },
  };
  const fetchImpl = async (url, options = {}) => {
    const method = options.method || 'GET';
    if (method === 'GET' && url.includes('/issues?')) return response(200, []);
    if (method === 'PATCH' && url.includes('/issues/comments/77')) {
      patched.push(JSON.parse(options.body).body);
      return response(200, { id: 77 });
    }
    if (method === 'PATCH' && url.endsWith('/issues/12')) return response(200, { state: 'closed' });
    throw new Error('unexpected fetch ' + method + ' ' + url);
  };
  const inbox = createGithubNovaControlInbox({
    missionClient: client,
    fetchImpl,
    repo: 'Rick84444/jaco-code',
    token: 'token',
    actor: 'Rick84444',
  });
  const state = { githubControl: { lastPollAt: 0, lastError: null, issues: {
    '12': { commandId: 'cmd-12', op: 'mission.create', missionId: 'mission-2', commentId: 77, status: 'ACTIVE', phase: 'READY', closed: false },
  }}};
  const result = await inbox.poll(state, { force: true });
  assert.equal(result.updates[0].status, 'DONE');
  assert.equal(state.githubControl.issues['12'].closed, true);
  assert.equal(patched[0].includes('**DONE**'), true);
});


test('tokenless Nova control reads Git ref, creates one durable mission, and performs no REST requests', async () => {
  const creates = [];
  const gitCalls = [];
  let httpFetched = false;
  const client = {
    async create(input) {
      creates.push(input);
      return { id: 'mission-git-1', status: 'ACTIVE', phase: 'READY', turn: 0, failures: 0, receipts: [] };
    },
    async get(id) { return { id, status: 'ACTIVE', phase: 'READY', turn: 0, failures: 0, receipts: [] }; },
    async resolve() { throw new Error('unexpected'); },
  };
  const payload = {
    schema: 'jaco.nova-control/v1',
    commandId: 'android-observe-git-001',
    op: 'mission.create',
    goal: 'Observe Android status and screen without mutation',
    allowedTasks: ['android-status', 'android-observe'],
  };
  const gitExecImpl = async (file,args) => {
    gitCalls.push([file,...args]);
    if (args[2] === 'fetch') return { stdout:'', stderr:'' };
    if (args[2] === 'show') return { stdout:JSON.stringify(payload), stderr:'' };
    throw new Error('unexpected git op '+args.join(' '));
  };

  const inbox = createGithubNovaControlInbox({
    missionClient: client,
    fetchImpl: async () => { httpFetched = true; throw new Error('REST must not be used in tokenless git-ref mode'); },
    gitExecImpl,
    repoRoot: '/repo',
    repo: 'Rick84444/jaco-code',
    token: '',
    actor: 'Rick84444',
    pollMs: 5000,
  });
  assert.equal(inbox.enabled, true);
  assert.equal(inbox.transport, 'git-ref');
  assert.equal(inbox.writeback, 'git-ref-when-authorized');
  assert.equal(inbox.pollMs, 30000);

  const state = {};
  const first = await inbox.poll(state, { force: true });
  assert.equal(first.accepted.length, 1);
  assert.equal(first.accepted[0].transport, 'git-ref');
  assert.equal(creates.length, 1);
  assert.equal(creates[0].source, 'git-control');
  assert.match(creates[0].idempotencyKey,/^git-control:Rick84444\/jaco-code:android-observe-git-001$/);
  assert.deepEqual(creates[0].allowedTasks, ['android-status', 'android-observe']);
  assert.equal(httpFetched, false);
  assert.deepEqual(gitCalls[0],[
    'git','-C','/repo','fetch','--quiet','--no-tags','origin',
    '+refs/heads/jaco-control:refs/jaco/nova-control'
  ]);
  assert.deepEqual(gitCalls[1],[
    'git','-C','/repo','show','refs/jaco/nova-control:.jaco/nova-control.json'
  ]);
  assert.equal(state.githubControl.issues['git:android-observe-git-001'].missionId, 'mission-git-1');
  assert.equal(state.githubControl.issues['git:android-observe-git-001'].commentId, null);

  const second = await inbox.poll(state, { force: true });
  assert.equal(second.accepted.length, 0);
  assert.equal(creates.length, 1);
});

test('git-ref command rejected by mission validation is recorded once, not retried every poll', async () => {
  let creates = 0;
  const client = {
    async create() { creates += 1; throw new Error('INVALID_MISSION_ALLOWED_TASKS'); },
    async get() { throw new Error('unexpected'); },
    async resolve() { throw new Error('unexpected'); },
  };
  const payload = {
    schema: 'jaco.nova-control/v1',
    commandId: 'android-observe-rejected-001',
    op: 'mission.create',
    goal: 'Observe Android without mutation',
    allowedTasks: ['android-status', 'android-observe'],
  };
  const gitExecImpl = async (file, args) => {
    if (args[2] === 'fetch') return { stdout: '', stderr: '' };
    if (args[2] === 'show') return { stdout: JSON.stringify(payload), stderr: '' };
    throw new Error('unexpected git op ' + args.join(' '));
  };
  const inbox = createGithubNovaControlInbox({
    missionClient: client,
    fetchImpl: async () => { throw new Error('REST must not be used'); },
    gitExecImpl,
    repoRoot: '/repo',
    repo: 'Rick84444/jaco-code',
    token: '',
    actor: 'Rick84444',
  });

  const state = {};
  const first = await inbox.poll(state, { force: true });
  assert.equal(first.error, undefined);
  assert.equal(first.accepted.length, 0);
  const record = state.githubControl.issues['git:android-observe-rejected-001'];
  assert.equal(record.status, 'REJECTED');
  assert.equal(record.closed, true);
  assert.equal(record.error, 'INVALID_MISSION_ALLOWED_TASKS');

  const second = await inbox.poll(state, { force: true });
  assert.equal(second.error, undefined);
  assert.equal(creates, 1);
});

test('transient mission-control failure is still retried on the next poll', async () => {
  let creates = 0;
  const client = {
    async create() { creates += 1; throw new Error('fetch failed'); },
    async get() { throw new Error('unexpected'); },
    async resolve() { throw new Error('unexpected'); },
  };
  const payload = { schema: 'jaco.nova-control/v1', commandId: 'transient-001', op: 'mission.create', goal: 'Check health' };
  const gitExecImpl = async (file, args) => (args[2] === 'show' ? { stdout: JSON.stringify(payload) } : { stdout: '' });
  const inbox = createGithubNovaControlInbox({
    missionClient: client, gitExecImpl, repoRoot: '/repo', repo: 'Rick84444/jaco-code', token: '', actor: 'Rick84444',
  });
  const state = {};
  assert.equal((await inbox.poll(state, { force: true })).error, 'fetch failed');
  assert.equal((await inbox.poll(state, { force: true })).error, 'fetch failed');
  assert.equal(creates, 2);
  assert.equal(state.githubControl.issues['git:transient-001'], undefined);
});


test('forced Git-only mode never calls REST even if a GH token is configured', async () => {
  const calls=[];
  let restCalled=false;
  const inbox=createGithubNovaControlInbox({
    missionClient:{
      async create(input) {calls.push(input);return {id:'mission-tokenless',status:'ACTIVE',phase:'READY',turn:0,failures:0,receipts:[]};},
      async get() {return {id:'mission-tokenless',status:'ACTIVE',phase:'READY',turn:0,failures:0,receipts:[]};},
      async resolve() {throw Error('unexpected');},
    },
    repo:'Rick84444/JACO-CODE',
    token:'preexisting-gh-token-do-not-use',
    transportMode:'git-ref',
    actor:'Rick84444',
    repoRoot:'/repo',
    gitExecImpl:async (file,args)=>{
      if(args[2]==='fetch') return {stdout:'',stderr:''};
      if(args[2]==='show') return {stdout:JSON.stringify({
        schema:'jaco.nova-control/v1',
        commandId:'forced-git-only-001',
        op:'mission.create',
        goal:'Check local status safely',
        allowedTasks:['git-status'],
      }),stderr:''};
      throw Error('Git receipt push unavailable in this fixture');
    },
    fetchImpl:async ()=>{restCalled=true;throw Error('REST MUST NOT BE USED');},
  });
  assert.equal(inbox.transport,'git-ref');
  assert.equal(inbox.writeback,'git-ref-when-authorized');
  const result=await inbox.poll({}, {force:true});
  assert.equal(restCalled,false);
  assert.equal(result.accepted.length,1);
  assert.equal(calls.length,1);
  assert.equal(calls[0].executor,'nova');
  assert.equal(result.statusReceipt.error,'GIT_CONTROL_STATUS_PUSH_UNAVAILABLE');
});

// Observed 2026-11-21: a command whose coding contract declared no scope threw CODING_CONTRACT_SCOPE_REQUIRED
// out of the whole poll, before the receipt publisher ran. The sender got no receipt for that command and none
// for anything sent afterwards: the channel had been frozen since 01:24 while commands kept arriving.
test('a refused command answers with a refusal and the channel keeps working', async () => {
  const seen = [];
  const client = {
    async create(input) { seen.push(input.goal); if (input.goal === 'bad') throw new Error('CODING_CONTRACT_SCOPE_REQUIRED'); return { id: 'mission-ok', status: 'ACTIVE' }; },
    async get() { return { id: 'mission-ok', status: 'ACTIVE', receipts: [] }; },
    async resolve() { throw new Error('unexpected'); },
  };
  const payload = id => ({ schema: 'jaco.nova-control/v1', commandId: id, op: 'mission.create', goal: id === 'refused-001' ? 'bad' : 'good' });
  let current = 'refused-001';
  const gitExecImpl = async (file, args) => (args[2] === 'show' ? { stdout: JSON.stringify(payload(current)) } : { stdout: '' });
  const inbox = createGithubNovaControlInbox({
    missionClient: client, gitExecImpl, repoRoot: '/repo', repo: 'Rick84444/jaco-code', token: '', actor: 'Rick84444',
  });
  const state = {};

  const refused = await inbox.poll(state, { force: true });
  assert.equal(refused.error, undefined, 'a refusal is an answer, not a poll failure');
  const record = state.githubControl.issues['git:refused-001'];
  assert.equal(record.status, 'REJECTED');
  assert.equal(record.error, 'CODING_CONTRACT_SCOPE_REQUIRED');
  assert.equal(record.closed, true);
  assert.equal(record.transport, 'git-ref', 'so the refusal reaches the published receipt index');

  // The next command is still accepted: one bad command no longer freezes the channel.
  current = 'accepted-002';
  const after = await inbox.poll(state, { force: true });
  assert.equal(after.accepted.length, 1);
  assert.deepEqual(seen, ['bad', 'good']);
});

test('the published receipt names the refusal so the sender can correct the command', async () => {
  const { gitControlReceiptSnapshot, controlRefusalCode } = await import('../../agents/lib/git-control-receipts.mjs');
  const snapshot = gitControlReceiptSnapshot({ issues: {
    'git:refused-001': { transport: 'git-ref', commandId: 'refused-001', op: 'invalid', status: 'REJECTED', error: 'CODING_CONTRACT_SCOPE_REQUIRED', closed: true },
  } });
  assert.equal(snapshot.entries[0].errorCode, 'CODING_CONTRACT_SCOPE_REQUIRED');
  assert.equal(snapshot.entries[0].status, 'REJECTED');
  assert.equal(snapshot.authoritative, false, 'a status index, never proof of completion');
  // Only named permanent refusals are decisions; anything else keeps its retry.
  assert.equal(controlRefusalCode(new Error('CODING_CONTRACT_SCOPE_REQUIRED')), 'CODING_CONTRACT_SCOPE_REQUIRED');
  assert.equal(controlRefusalCode(new Error('GITHUB_CONTROL_HTTP_401:Bad credentials')), null);
  assert.equal(controlRefusalCode(new Error('fetch failed')), null);
});

// Observed 2026-11-21: the inbox held a credential the API rejected and retried it 42,518 times. It read no
// command and published no receipt for 20 hours, while the git transport beside it could authenticate through
// the host credential helper the whole time. A rejected credential now retires the API transport, once.
test('a credential the API rejects falls back to the git transport instead of repeating forever', async () => {
  let apiCalls = 0, gitReads = 0;
  const fetchImpl = async () => { apiCalls += 1; return { ok: false, status: 401, text: async () => JSON.stringify({ message: 'Bad credentials' }) }; };
  const payload = { schema: 'jaco.nova-control/v1', commandId: 'after-fallback-001', op: 'mission.create', goal: 'Check health' };
  const gitExecImpl = async (file, args) => {
    if (args[2] === 'show') { gitReads += 1; return { stdout: JSON.stringify(payload) }; }
    return { stdout: '' };
  };
  const created = [];
  const inbox = createGithubNovaControlInbox({
    missionClient: { async create(input) { created.push(input.goal); return { id: 'mission-1', status: 'ACTIVE' }; }, async get() { return { id: 'mission-1', status: 'ACTIVE', receipts: [] }; }, async resolve() { throw new Error('unexpected'); } },
    fetchImpl, gitExecImpl, repoRoot: '/repo', repo: 'Rick84444/jaco-code', token: 'rejected-token', actor: 'Rick84444',
  });
  assert.equal(inbox.transport, 'github-api', 'a configured token still selects the API first');

  const state = {};
  const first = await inbox.poll(state, { force: true });
  assert.match(String(first.error), /GITHUB_CONTROL_HTTP_401/);
  assert.equal(inbox.transport, 'git-ref', 'the rejected credential retired the API transport');
  assert.equal(inbox.writeback, 'git-ref-when-authorized');

  // The very next poll works over git, and the command is finally read.
  const callsBefore = apiCalls;
  const second = await inbox.poll(state, { force: true });
  assert.equal(second.accepted.length, 1);
  assert.deepEqual(created, ['Check health']);
  assert.ok(gitReads > 0, 'the command came from the git ref');
  assert.equal(apiCalls, callsBefore, 'the rejected credential is never retried');
});

// Tomgångsanrop: idle polling must back off instead of hitting GitHub at the
// base interval forever, cap at maxPollMs, and reset on real activity.
test('idle polls back off exponentially, cap, and reset on activity', async () => {
  let serveCommand = false;
  const fetchImpl = async (url, options = {}) => {
    const method = options.method || 'GET';
    if (method === 'GET' && url.includes('/issues?')) {
      if (!serveCommand) return response(200, []);
      return response(200, [{
        number: 43,
        title: '[JACO NOVA] wake',
        user: { login: 'Rick84444' },
        body: '<!-- jaco-nova-control:v1 -->\n```json\n' + JSON.stringify({
          schema: 'jaco.nova-control/v1', commandId: 'wake-after-idle-001',
          op: 'mission.create', goal: 'wake up', allowedTasks: ['repo-list'],
        }) + '\n```',
      }]);
    }
    if (method === 'POST' && url.endsWith('/issues/43/comments')) return response(201, { id: 9002 });
    if (method === 'PATCH' && url.endsWith('/issues/43')) return response(200, {});
    throw new Error('unexpected fetch ' + method + ' ' + url);
  };
  const client = {
    async create() { return { id: 'mission-wake', status: 'DONE', phase: 'DONE', turn: 1, failures: 0, receipts: [] }; },
    async get() { return { id: 'mission-wake', status: 'DONE', phase: 'DONE', turn: 1, failures: 0, receipts: [] }; },
    async resolve() { throw new Error('unexpected'); },
  };
  const inbox = createGithubNovaControlInbox({
    missionClient: client, fetchImpl, repo: 'Rick84444/jaco-code',
    token: 'test-token', actor: 'Rick84444', pollMs: 5000, maxPollMs: 20000,
  });
  assert.equal(inbox.pollMs, 5000);
  assert.equal(inbox.basePollMs, 5000);
  const state = {};
  assert.equal((await inbox.poll(state, { force: true })).nextPollMs, 10000, 'first idle poll doubles');
  assert.equal((await inbox.poll(state, { force: true })).nextPollMs, 20000);
  assert.equal((await inbox.poll(state, { force: true })).nextPollMs, 20000, 'capped at maxPollMs');
  assert.equal(inbox.pollMs, 20000);
  assert.equal(inbox.idleStreak, 3);
  serveCommand = true;
  const active = await inbox.poll(state, { force: true });
  assert.equal(active.accepted.length, 1);
  assert.equal(active.activity, true);
  assert.equal(active.nextPollMs, 5000, 'activity resets to base interval');
  assert.equal(inbox.idleStreak, 0);
});

test('poll errors back off instead of hammering a failing endpoint', async () => {
  const inbox = createGithubNovaControlInbox({
    missionClient: { async create() {}, async get() {}, async resolve() {} },
    fetchImpl: async () => response(500, { message: 'boom' }),
    repo: 'Rick84444/jaco-code', token: 'test-token', actor: 'Rick84444',
    pollMs: 5000, maxPollMs: 60000,
  });
  const state = {};
  const first = await inbox.poll(state, { force: true });
  assert.match(String(first.error), /GITHUB_CONTROL_HTTP_500/);
  assert.equal(first.nextPollMs, 10000);
  assert.equal((await inbox.poll(state, { force: true })).nextPollMs, 20000);
});

test('a disabled inbox reports the exact reason, never a generic invalid', async () => {
  const lite = createGithubNovaControlInbox({
    missionClient: {}, repo: '',
    disabledReason: 'GITHUB_CONTROL_LITE_NO_OWN_REPO:test reason',
  });
  assert.equal(lite.enabled, false);
  assert.equal(lite.disabledReason, 'GITHUB_CONTROL_LITE_NO_OWN_REPO:test reason');
  assert.equal((await lite.poll({}, { force: true })).disabledReason, 'GITHUB_CONTROL_LITE_NO_OWN_REPO:test reason');
  const invalid = createGithubNovaControlInbox({ missionClient: {}, repo: 'no-slash' });
  assert.match(invalid.disabledReason, /^GITHUB_CONTROL_REPO_INVALID:no-slash/);
  const on = createGithubNovaControlInbox({ missionClient: {}, repo: 'Rick84444/jaco-code', actor: 'Rick84444' });
  assert.equal(on.enabled, true, 'starts by default with a configured repo');
  assert.equal(on.disabledReason, null);
  assert.equal(on.status().enabled, true);
});

// Regression: on the Windows local hub, JACO_AURA_ONLY_OPERATOR=1 was wired
// to repo:'' so GitHub control never started, and polling only began after
// Workplace join. It must start by default, early, with an exact status.
test('hands-off agent starts GitHub control by default and before Workplace', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../agents/hands-off-agent.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /JACO_AURA_ONLY_OPERATOR === '1' \? \{ repo: '' \}/, 'Aura-only must not disable the inbox');
  assert.match(src, /JACO_GITHUB_CONTROL/, 'explicit opt-out exists');
  assert.match(src, /Started by default for/, 'start is logged with configuration');
  assert.match(src, /Not started: \$\{githubControl\.disabledReason/, 'not-started is logged with exact reason');
  assert.ok(
    src.indexOf('const githubControlTimer = startGithubControlPolling(state);') < src.indexOf('const workplace = await joinWorkplace({'),
    'polling starts before Workplace join, not after it',
  );
  assert.doesNotMatch(src, /setInterval\(\(\) => \{\s*void pollGithubControlInBackground/, 'no fixed-interval idle polling');
});
