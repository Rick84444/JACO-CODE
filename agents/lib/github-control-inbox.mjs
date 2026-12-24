import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGitControlReceiptPublisher, controlRefusalCode } from './git-control-receipts.mjs';
import { prepareChatGptStrategy, createLocalAuraGraphClient } from './chatgpt-strategy-control.mjs';
const execFileAsync = promisify(execFile);
const DEFAULT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const API = 'https://api.github.com';
const MARKER = '<!-- jaco-nova-control:v1 -->';
const TITLE_PREFIX = '[JACO NOVA]';
const TERMINAL = new Set(['DONE', 'CANCELLED']);
const GRAPH_TERMINAL = new Set(['VERIFIED','CANCELLED','EXHAUSTED']);
// Mission-control validation codes: resubmitting the same command can never succeed.
const PERMANENT_MISSION_ERROR = /^(CHATGPT_STRATEGY_[A-Z_]+|INVALID_[A-Z_]+|GOAL_REQUIRED|IDEMPOTENCY_KEY_REQUIRED|CODING_CONTRACT_REQUIRED|WINDOWS_WMI_REQUIRES_DESKTOP_AGENTOS|NOVA_MISSION_NOT_FOUND)\b/;

// An installed copy has no source checkout, so it has no default control repository. This looks at where
// JACO's own code lies, not at JACO_REPO_ROOT, which can point at the operator's project.
const SOURCE_CHECKOUT = existsSync(resolve(DEFAULT_REPO_ROOT, '.git'));

export function createGithubNovaControlInbox({
  missionClient,
  fetchImpl = globalThis.fetch,
  repo = process.env.JACO_GITHUB_CONTROL_REPO || (SOURCE_CHECKOUT ? 'Rick84444/jaco-code' : ''),
  token = process.env.JACO_GITHUB_CONTROL_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '',
  transportMode = process.env.JACO_GITHUB_CONTROL_TRANSPORT || 'auto',
  actor = process.env.JACO_GITHUB_CONTROL_ACTOR || String(repo).split('/')[0],
  pollMs = Number(process.env.JACO_GITHUB_CONTROL_POLL_MS || 15000),
  maxPollMs = Number(process.env.JACO_GITHUB_CONTROL_MAX_POLL_MS || 300000),
  disabledReason = '',
  log = () => {},
  repoRoot = process.env.JACO_REPO_ROOT || DEFAULT_REPO_ROOT,
  gitBin = process.env.JACO_GIT_BIN || 'git',
  gitControlRef = process.env.JACO_GIT_CONTROL_REF || 'refs/heads/jaco-control',
  gitControlLocalRef = process.env.JACO_GIT_NOVA_CONTROL_LOCAL_REF || 'refs/jaco/nova-control',
  gitControlPath = process.env.JACO_GIT_NOVA_CONTROL_PATH || '.jaco/nova-control.json',
  gitExecImpl = execFileAsync,
  strategyEnv = process.env,
  strategyClient = null,
} = {}) {
  if (!missionClient) throw new Error('GITHUB_CONTROL_MISSION_CLIENT_REQUIRED');
  // Instantiate the optional strategy connector only on a real strategy command.
  // A bad SEER configuration must never disable ordinary Git mission receipts.
  let defaultAuraGraphs=null;
  const graphs=()=>strategyClient||(defaultAuraGraphs ||= createLocalAuraGraphClient({env:strategyEnv,fetchImpl}));
  const [owner, name] = String(repo).split('/');
  const configured = Boolean(owner && name && actor) && !disabledReason;
  // Never silent: a disabled inbox always carries the exact reason and the
  // one setting that enables it, instead of a generic "invalid" status.
  const effectiveDisabledReason = configured ? null
    : disabledReason
    || (!repo && !SOURCE_CHECKOUT
      ? 'GITHUB_CONTROL_INSTALLED_NO_OWN_REPO:an installed JACO takes no commands from the source repository (set JACO_GITHUB_CONTROL_REPO=owner/repository to use your own)'
      : !owner || !name
      ? `GITHUB_CONTROL_REPO_INVALID:${repo || '(empty)'} (set JACO_GITHUB_CONTROL_REPO=owner/repository)`
      : 'GITHUB_CONTROL_ACTOR_REQUIRED (set JACO_GITHUB_CONTROL_ACTOR=<github-login>)');
  // A token the API rejects is worse than no token: observed 2026-11-21, the inbox retried the same rejected
  // credential 42,518 times, read no command and published no receipt, while the git transport beside it
  // could authenticate through the host credential helper the whole time. The first "Bad credentials" now
  // retires the API transport for this process and falls back to git, which needs no token at all.
  let transport = transportMode === 'git-ref' ? 'git-ref' : token ? 'github-api' : 'git-ref';
  const retireApiTransport = reason => {
    if (transport !== 'github-api') return false;
    transport = 'git-ref';
    log('warn', `GitHub control: API credential rejected (${reason}); continuing on the git transport, which needs no token`);
    return true;
  };
  const effectivePollMs = transport === 'github-api'
    ? Math.max(5000, Number.isFinite(pollMs) ? pollMs : 15000)
    : Math.max(30000, Number.isFinite(pollMs) ? pollMs : 30000);
  // Idle backoff (tomgång): polling GitHub every base interval forever burns
  // API quota / git fetches / CPU when nothing is happening. Each poll with
  // no accepted command, no status update, no published receipt and no open
  // tracked mission doubles the next interval up to maxPollMs; any activity
  // (or an open tracked mission) resets it to the base interval at once.
  // Errors back off the same way, so a failing endpoint is not hammered.
  const effectiveMaxPollMs = Math.max(effectivePollMs, Number.isFinite(maxPollMs) ? maxPollMs : 300000);
  let idleStreak = 0;
  let currentPollMs = effectivePollMs;
  const notePollActivity = activity => {
    const before = currentPollMs;
    if (activity) { idleStreak = 0; currentPollMs = effectivePollMs; }
    else {
      idleStreak += 1;
      currentPollMs = Math.min(effectiveMaxPollMs, effectivePollMs * 2 ** idleStreak);
    }
    if (currentPollMs !== before)
      log('info', `GitHub control: ${activity ? 'activity, poll interval reset' : `idle x${idleStreak}, poll backoff`} to ${currentPollMs}ms (base ${effectivePollMs}ms, max ${effectiveMaxPollMs}ms)`);
    return currentPollMs;
  };
  // One canonical mission inbox. Git without an API token uses a separate
  // status ref for acknowledgements instead of introducing a second server.
  const gitReceiptPublisher = transport === 'github-api' ? null : createGitControlReceiptPublisher({
    repo, repoRoot, gitBin, gitExecImpl, log,
  });

  async function api(path, options = {}) {
    const response = await fetchImpl(API + path, {
      method: options.method || 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        'content-type': 'application/json',
        'user-agent': 'jaco-nova-local-control/1',
        'x-github-api-version': '2022-11-28',
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    let body = {};
    try { body = text ? JSON.parse(text) : {}; } catch { body = { message: text.slice(0, 500) }; }
    if (!response.ok) {
      const error = new Error(`GITHUB_CONTROL_HTTP_${response.status}:${body?.message || 'request failed'}`);
      error.status = response.status;
      throw error;
    }
    return body;
  }

  function ensureState(state) {
    state.githubControl ||= { lastPollAt: 0, issues: {}, lastError: null };
    state.githubControl.issues ||= {};
    return state.githubControl;
  }

  async function readGitControl() {
    await gitExecImpl(gitBin, [
      '-C', repoRoot,
      'fetch', '--quiet', '--no-tags',
      'origin',
      `+${gitControlRef}:${gitControlLocalRef}`,
    ], {
      timeout: 30000,
      maxBuffer: 1024 * 1024,
      env: process.env,
    });
    const { stdout } = await gitExecImpl(gitBin, [
      '-C', repoRoot,
      'show', `${gitControlLocalRef}:${gitControlPath}`,
    ], {
      timeout: 15000,
      maxBuffer: 1024 * 1024,
      env: process.env,
    });
    return String(stdout || '').trim();
  }

  async function listCommands() {
    if (transport === 'git-ref') {
      const raw = await readGitControl();
      if (!raw) return [];
      return [{
        number: null,
        title: '[JACO NOVA] Git control ref',
        user: { login: actor },
        body: `${MARKER}\n${raw}`,
        transport: 'git-ref',
      }];
    }

    const params = new URLSearchParams({
      state: 'open',
      creator: actor,
      per_page: '50',
      sort: 'created',
      direction: 'asc',
    });
    const issues = await api(`/repos/${owner}/${name}/issues?${params}`);
    return (Array.isArray(issues) ? issues : []).filter(issue =>
      !issue.pull_request &&
      issue.user?.login === actor &&
      String(issue.title || '').startsWith(TITLE_PREFIX) &&
      String(issue.body || '').includes(MARKER)
    );
  }

  async function postComment(issueNumber, body) {
    if (transport === 'git-ref') return null;
    return await api(`/repos/${owner}/${name}/issues/${issueNumber}/comments`, {
      method: 'POST',
      body: { body },
    });
  }

  async function updateComment(commentId, body) {
    if (transport === 'git-ref') return null;
    return await api(`/repos/${owner}/${name}/issues/comments/${commentId}`, {
      method: 'PATCH',
      body: { body },
    });
  }

  async function closeIssue(issueNumber) {
    if (transport === 'git-ref') return null;
    return await api(`/repos/${owner}/${name}/issues/${issueNumber}`, {
      method: 'PATCH',
      body: { state: 'closed', state_reason: 'completed' },
    });
  }

  // Preserve a valid command ID even when the operator policy rejects a
  // command before execution. Never use a public error string as a key.
  function recoverCommandId(issue){
    try{
      const raw=String(issue.body||'');
      const markerAt=raw.indexOf(MARKER);
      if(markerAt<0)return null;
      const content=raw.slice(markerAt+MARKER.length);
      const fenced=content.match(/```json\s*([\s\S]*?)\s*```/i);
      const data=JSON.parse((fenced?fenced[1]:content).trim());
      const id=String(data?.commandId||'').trim();
      return data?.schema==='jaco.nova-control/v1'&&/^[a-zA-Z0-9._:-]{6,160}$/.test(id)?id:null;
    }catch{return null;}
  }

  function parse(issue) {
    const raw = String(issue.body || '');
    const markerAt = raw.indexOf(MARKER);
    if (markerAt < 0) throw new Error('GITHUB_CONTROL_MARKER_REQUIRED');
    const after = raw.slice(markerAt + MARKER.length);
    const fenced = after.match(/\`\`\`json\s*([\s\S]*?)\s*\`\`\`/i);
    const jsonText = (fenced ? fenced[1] : after).trim();
    if (!jsonText || jsonText.length > 60000) throw new Error('GITHUB_CONTROL_PAYLOAD_INVALID_SIZE');

    let payload;
    try { payload = JSON.parse(jsonText); }
    catch { throw new Error('GITHUB_CONTROL_INVALID_JSON'); }

    if (payload?.schema !== 'jaco.nova-control/v1') throw new Error('GITHUB_CONTROL_SCHEMA_UNSUPPORTED');
    const commandId = String(payload.commandId || '').trim();
    if (!/^[a-zA-Z0-9._:-]{6,160}$/.test(commandId)) throw new Error('GITHUB_CONTROL_COMMAND_ID_INVALID');
    const op = String(payload.op || 'mission.create');

    if (op === 'strategy.graph.create') {
      if(issue.number != null || transport!=='git-ref') throw new Error('CHATGPT_STRATEGY_GIT_REF_REQUIRED');
      return {schema:payload.schema,commandId,op,
        graph:prepareChatGptStrategy({...payload,commandId}, {env:strategyEnv,repo})};
    }

    if (op === 'mission.create') {
      const goal = String(payload.goal || '').trim();
      if (!goal || goal.length > 12000) throw new Error('GITHUB_CONTROL_GOAL_REQUIRED');
      if (payload.executor && payload.executor !== 'nova') throw new Error('GITHUB_CONTROL_EXECUTOR_MUST_BE_NOVA');
      if (payload.allowedTasks !== undefined && !Array.isArray(payload.allowedTasks)) throw new Error('GITHUB_CONTROL_ALLOWED_TASKS_INVALID');
      if (payload.contract !== undefined && (!payload.contract || typeof payload.contract !== 'object' || Array.isArray(payload.contract))) {
        throw new Error('GITHUB_CONTROL_CONTRACT_INVALID');
      }
      return {
        schema: payload.schema,
        commandId,
        op,
        goal,
        ...(payload.contract ? { contract: payload.contract } : {}),
        ...(payload.allowedTasks ? { allowedTasks: payload.allowedTasks.map(String) } : {}),
      };
    }

    if (op === 'mission.resolve') {
      const missionId = String(payload.missionId || '').trim();
      const decision = String(payload.decision || '').trim();
      const note = String(payload.note || '').trim();
      if (!missionId || missionId.length > 200) throw new Error('GITHUB_CONTROL_MISSION_ID_REQUIRED');
      if (!['resume', 'cancel', 'confirm'].includes(decision)) throw new Error('GITHUB_CONTROL_DECISION_INVALID');
      if (!note || note.length > 500) throw new Error('GITHUB_CONTROL_RESOLUTION_NOTE_REQUIRED');
      if (/\[approve-spend\]/i.test(note)) throw new Error('GITHUB_CONTROL_SPEND_APPROVAL_NOT_ALLOWED');
      return { schema: payload.schema, commandId, op, missionId, decision, note };
    }

    throw new Error('GITHUB_CONTROL_OPERATION_UNSUPPORTED');
  }

  function statusText(record, mission) {
    const receipts = Array.isArray(mission?.receipts) ? mission.receipts.length : 0;
    const missing = Array.isArray(mission?.contractStatus?.missing) ? mission.contractStatus.missing : [];
    return [
      '<!-- jaco-nova-local-status:v1 -->',
      '### JACO Nova local',
      `- command: \`${record.commandId}\``,
      `- mission: \`${record.missionId || '-'}\``,
      `- status: **${mission?.status || record.status || 'UNKNOWN'}**`,
      `- phase: \`${mission?.phase || '-'}\``,
      `- turn: ${Number(mission?.turn || 0)}`,
      `- failures: ${Number(mission?.failures || 0)}`,
      `- receipts: ${receipts}`,
      ...(missing.length ? [`- verification missing: ${missing.join(', ')}`] : []),
      '',
      'GitHub is transport only; canonical mission state remains local in JACO.',
    ].join('\n');
  }

  async function submit(command, issue) {
    if(command.op === 'strategy.graph.create') return await graphs().create(command.graph);
    if (command.op === 'mission.create') {
      return await missionClient.create({
        goal: command.goal,
        idempotencyKey: issue.number == null
          ? `git-control:${repo}:${command.commandId}`
          : `github-control:${repo}#${issue.number}:${command.commandId}`,
        source: issue.number == null ? 'git-control' : 'github-control',
        executor: 'nova',
        ...(command.contract ? { contract: command.contract } : {}),
        ...(command.allowedTasks ? { allowedTasks: command.allowedTasks } : {}),
      });
    }
    return await missionClient.resolve(command.missionId, {
      decision: command.decision,
      note: `github-control:${command.commandId} ${command.note}`,
    });
  }

  async function acceptIssue(issue, control) {
    let command;
    try {
      command = parse(issue);
    } catch (error) {
      const comment = await postComment(issue.number, [
        '<!-- jaco-nova-local-status:v1 -->',
        '### JACO Nova local — REJECTED',
        `- error: \`${String(error.message || error).slice(0, 300)}\``,
      ].join('\n')).catch(() => null);
      const rejectedId=issue.number == null ? recoverCommandId(issue) : null;
      control.issues[issue.number == null ? (rejectedId ? 'git:'+rejectedId : 'git:invalid') : String(issue.number)] = {
        commandId: issue.number == null ? (rejectedId || 'invalid-control-ref') : null,
        op: 'invalid',
        missionId: null,
        commentId: comment?.id || null,
        transport: issue.number == null ? 'git-ref' : 'github-api',
        error: String(error?.message || 'GITHUB_CONTROL_INVALID').slice(0,100),
        status: 'REJECTED',
        closed: true,
      };
      await closeIssue(issue.number).catch(() => {});
      return { accepted: false, issue: issue.number, error: error.message };
    }

    const key = issue.number == null ? `git:${command.commandId}` : String(issue.number);
    if (control.issues[key]?.commandId === command.commandId) {
      return { accepted: false, duplicate: true, issue: issue.number };
    }

    let mission;
    try {
      mission = await submit(command, issue);
    } catch (error) {
      // A validation error will fail identically on every poll; record it once
      // instead of retrying the same command forever. Transient errors still retry.
      if (!PERMANENT_MISSION_ERROR.test(String(error?.message || ''))) throw error;
      const comment = issue.number == null ? null : await postComment(issue.number, [
        '<!-- jaco-nova-local-status:v1 -->',
        '### JACO Nova local — REJECTED',
        `- command: \`${command.commandId}\``,
        `- error: \`${String(error.message).slice(0, 300)}\``,
      ].join('\n')).catch(() => null);
      control.issues[key] = {
        commandId: command.commandId,
        op: command.op,
        missionId: null,
        commentId: comment?.id || null,
        issueNumber: issue.number ?? null,
        transport: issue.number == null ? 'git-ref' : 'github-api',
        status: 'REJECTED',
        error: String(error.message).slice(0, 300),
        closed: true,
      };
      if (issue.number != null) await closeIssue(issue.number).catch(() => {});
      log('warn', `GitHub control rejected ${command.commandId}: ${String(error.message).slice(0, 200)}`);
      return { accepted: false, rejected: true, issue: issue.number ?? null, commandId: command.commandId, error: error.message };
    }

    const isGraph=command.op==='strategy.graph.create';
    const record = {
      commandId: command.commandId,
      op: command.op,
      missionId: isGraph?null:mission.id,
      ...(isGraph?{graphId:mission.id}:{}),
      commentId: null,
      status: mission.status,
      phase: isGraph?'STRATEGY':mission.phase || null,
      closed: false,
    };
    const comment = issue.number == null ? null : await postComment(issue.number, statusText(record, mission));
    record.commentId = comment?.id || null;
    record.issueNumber = issue.number ?? null;
    record.transport = issue.number == null ? 'git-ref' : 'github-api';
    control.issues[key] = record;

    if ((isGraph?GRAPH_TERMINAL:TERMINAL).has(String(mission.status))) {
      if (issue.number != null) await closeIssue(issue.number);
      record.closed = true;
    }
    return { accepted: true, issue: issue.number ?? null,
      ...(isGraph?{graphId:mission.id}:{missionId:mission.id}),op: command.op, transport: record.transport };
  }

  async function refreshTracked(control) {
    const updates = [];
    for (const [issueNumber, record] of Object.entries(control.issues)) {
      if ((!record?.missionId&&!record?.graphId) || record.closed) continue;
      let mission;
      try { mission = record.graphId ? await graphs().get(record.graphId) : await missionClient.get(record.missionId); }
      catch { continue; }
      // SEER may confirm that a once-tracked graph no longer exists (404).
      // Never dereference null or let a stale strategy graph poison the entire
      // inbox: continue processing ordinary missions and later Git commands.
      // This is an unknown outcome, NOT a successful graph completion.
      if(record.graphId && !mission?.id){
        record.status='UNVERIFIED';
        record.phase='GRAPH_MISSING';
        record.error='CHATGPT_STRATEGY_GRAPH_NOT_FOUND';
        record.closed=true;
        updates.push({issue:record.issueNumber??null,graphId:record.graphId,
          status:record.status,errorCode:record.error});
        if(record.commentId)await updateComment(record.commentId,statusText(record,{status:record.status,phase:record.phase})).catch(()=>{});
        continue;
      }
      if(!mission)continue;

      const statusChanged =
        mission.status !== record.status ||
        mission.phase !== record.phase ||
        Number(mission.turn || 0) !== Number(record.turn || 0) ||
        Number(mission.failures || 0) !== Number(record.failures || 0) ||
        (Array.isArray(mission.receipts) ? mission.receipts.length : 0) !== Number(record.receipts || 0);

      record.status = mission.status;
      record.phase = record.graphId?'STRATEGY':mission.phase || null;
      record.turn = Number(mission.turn || 0);
      record.failures = Number(mission.failures || 0);
      record.receipts = Array.isArray(mission.receipts) ? mission.receipts.length : 0;

      if (statusChanged && record.commentId) {
        await updateComment(record.commentId, statusText(record, mission)).catch(() => {});
        updates.push({ issue: record.issueNumber ?? null, missionId: mission.id, status: mission.status });
      }

      if ((record.graphId?GRAPH_TERMINAL:TERMINAL).has(String(mission.status))) {
        if (record.issueNumber != null) await closeIssue(record.issueNumber).catch(() => {});
        record.closed = true;
      }
    }
    return updates;
  }

  return {
    enabled: configured,
    disabledReason: effectiveDisabledReason,
    repo,
    actor,
    basePollMs: effectivePollMs,
    maxPollMs: effectiveMaxPollMs,
    // Current (possibly backed-off) interval; schedulers must use this
    // after every poll, not a fixed interval captured at start.
    get pollMs() { return currentPollMs; },
    get idleStreak() { return idleStreak; },
    status() {
      return {
        enabled: configured,
        disabledReason: effectiveDisabledReason,
        repo, actor, transport,
        basePollMs: effectivePollMs,
        pollMs: currentPollMs,
        maxPollMs: effectiveMaxPollMs,
        idleStreak,
      };
    },
    // Getters, so a fallback away from a rejected credential is reported truthfully rather than
    // frozen at whatever the transport was when this object was built.
    get transport() { return transport; },
    get writeback() { return transport === 'github-api' ? 'github' : 'git-ref-when-authorized'; },

    async poll(state, { force = false } = {}) {
      const control = ensureState(state);
      if (!configured) return { enabled: false, disabledReason: effectiveDisabledReason, accepted: [], updates: [], nextPollMs: currentPollMs, idleStreak };
      const now = Date.now();
      if (!force && now - Number(control.lastPollAt || 0) < currentPollMs) {
        return { enabled: true, skipped: true, accepted: [], updates: [], nextPollMs: currentPollMs - (now - Number(control.lastPollAt || 0)), idleStreak };
      }
      control.lastPollAt = now;

      try {
        const updates = await refreshTracked(control);
        const issues = await listCommands();
        const accepted = [];
        for (const issue of issues) {
          let commandId = null;
          if (issue.number == null) commandId = recoverCommandId(issue);
          const key = issue.number == null ? (commandId ? `git:${commandId}` : 'git:invalid') : String(issue.number);
          const record = control.issues[key];
          if (record && (record.closed || record.commandId)) continue;
          let result;
          try {
            result = await acceptIssue(issue, control);
          } catch (error) {
            // A command the runtime refuses is an answer, not a reason to stop answering. This used to
            // throw out of the whole poll before the receipt publisher below ever ran, so one malformed
            // command froze the channel: the sender saw no receipt for it and none for anything after it.
            // Only a named, permanent refusal is recorded; a transient failure keeps its existing retry.
            const code = controlRefusalCode(error);
            if (!code) throw error;
            control.issues[key] = {
              ...(record || {}),
              commandId: commandId || record?.commandId || null,
              transport: issue.transport === 'git-ref' ? 'git-ref' : record?.transport,
              op: record?.op || 'invalid',
              status: 'REJECTED',
              error: code,
              closed: true,
            };
            log('warn', `GitHub control: command ${commandId || key} rejected: ${code}`);
            continue;
          }
          if (result.accepted) accepted.push(result);
        }
        // Best-effort telemetry: inability to push Git status must never block
        // canonical Nova execution, nor cause duplicate mission creation.
        const statusReceipt = gitReceiptPublisher ? await gitReceiptPublisher.publish(control) : null;
        control.lastError = null;
        const hasOpenTracked = Object.values(control.issues || {}).some(record => record && !record.closed && record.missionId);
        const activity = accepted.length > 0 || updates.length > 0 || Boolean(statusReceipt?.sent) || hasOpenTracked;
        const nextPollMs = notePollActivity(activity);
        if (accepted.length || updates.length || statusReceipt?.sent)
          log('info', `GitHub control: ${accepted.length} command(s), ${updates.length} status update(s), receipt=${statusReceipt?.sent ? 'published' : statusReceipt?.reason || 'local'}`);
        return { enabled: true, accepted, updates, statusReceipt, activity, nextPollMs, idleStreak };
      } catch (error) {
        control.lastError = String(error.message || error).slice(0, 500);
        if (/^GITHUB_CONTROL_HTTP_(401|403)/.test(control.lastError) && retireApiTransport(control.lastError)) {
          // Poll again straight away on the transport that can actually authenticate.
          control.lastPollAt = 0;
          idleStreak = 0;
          currentPollMs = effectivePollMs;
          return { enabled: true, accepted: [], updates: [], transport, error: control.lastError, nextPollMs: 0, idleStreak };
        }
        const nextPollMs = notePollActivity(false);
        log('warn', `GitHub control poll failed: ${control.lastError}; next poll in ${nextPollMs}ms`);
        return { enabled: true, accepted: [], updates: [], error: control.lastError, nextPollMs, idleStreak };
      }
    },
  };
}

export const GITHUB_NOVA_CONTROL_MARKER = MARKER;
export const GITHUB_NOVA_CONTROL_TITLE_PREFIX = TITLE_PREFIX;
