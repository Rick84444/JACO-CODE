// What this account needs before JACO works end to end, computed only from what the computers and the
// account report. Each check is ready, needed (with the exact next step) or unknown (not reported).
// The score counts ready checks; unknown is never counted as ready, and nothing here is an opinion.

export const SCOPE_LABELS = Object.freeze({
  'jaco.read': 'see computers, Aura status and the Gameboard',
  'jaco.tools': 'read through shared tools and files',
  'jaco.write': 'change files and connections you allow',
  'jaco.goal': 'give Aura goals',
  'jaco.memory': 'read and write the shared memory',
});
// A chat needs these to work with the computer at all; the rest are the user's choice.
const WORKING_SCOPES = ['jaco.read', 'jaco.tools', 'jaco.memory'];
const IDLE_DAYS = 14;

const parts = v => /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/.exec(String(v ?? ''))?.slice(1).map(Number) ?? null;
export const versionCompare = (a, b) => {
  const x = parts(a), y = parts(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
};

const check = (id, title, state, need = '', items = []) => ({ id, title, state, need, items });

/**
 * @param {{computers?: Array<any>|null, assistants?: Array<any>|null, latestVersion?: string, ownerQuota?: boolean, now?: number}} input
 */
export function assessReadiness({ computers = null, assistants = null, latestVersion = '', ownerQuota = false, now = Date.now() } = {}) {
  const checks = [];
  const all = Array.isArray(computers) ? computers : null;
  const online = all ? all.filter(c => c.online) : [];
  const fresh = online.filter(c => c.health && !c.stale);

  checks.push(all === null
    ? check('computer', 'A computer is connected', 'unknown', 'JACO Cloud did not answer. Reload the page.')
    : online.length
      ? check('computer', 'A computer is connected', 'ready', '', online.map(c => c.label))
      : check('computer', 'A computer is connected', 'needed', all.length
        ? `Start JACO on ${all.map(c => c.label).join(' or ')} and keep it running.`
        : 'Install JACO on your computer, then open Devices and JACO Link.'));

  if (online.length) {
    const behind = [], unknown = [];
    for (const c of online) {
      const have = c.health?.computer?.jaco || '';
      const cmp = versionCompare(have, latestVersion);
      if (cmp === null) unknown.push(c.label); else if (cmp < 0) behind.push(`${c.label} runs ${have}`);
    }
    checks.push(behind.length
      ? check('version', 'JACO is up to date', 'needed', `Update to ${latestVersion}: run jaco-lite update, or install Setup again on Windows.`, behind)
      : unknown.length
        ? check('version', 'JACO is up to date', 'unknown', latestVersion
          ? 'This computer does not report its JACO version yet. Updating JACO adds it.'
          : 'The latest release could not be read.', unknown)
        : check('version', 'JACO is up to date', 'ready', '', online.map(c => `${c.label} ${c.health.computer.jaco}`)));

    checks.push(fresh.length === online.length
      ? check('report', 'Computers report their health', 'ready')
      : check('report', 'Computers report their health', 'unknown',
        'No recent report. Keep JACO running for a few minutes, or update it.', online.filter(c => !fresh.includes(c)).map(c => c.label)));

    const memory = fresh.filter(c => c.health.memory.usedPct !== null && c.health.memory.usedPct >= 90);
    checks.push(fresh.length
      ? memory.length
        ? check('memory', 'Memory has room', 'needed', 'Close large programs you do not need. The largest ones are listed under each computer.',
          memory.map(c => `${c.label} ${Math.round(c.health.memory.usedPct)}% used`))
        : check('memory', 'Memory has room', 'ready')
      : check('memory', 'Memory has room', 'unknown'));

    const disk = fresh.filter(c => c.health.disk.usedPct !== null && c.health.disk.usedPct >= 95);
    checks.push(fresh.length
      ? disk.length
        ? check('disk', 'Disk has room', 'needed', 'Free space: builds, updates and model downloads fail without it.',
          disk.map(c => `${c.label} ${c.health.disk.freeGb?.toFixed(1)} GB free`))
        : check('disk', 'Disk has room', 'ready')
      : check('disk', 'Disk has room', 'unknown'));
  }

  const chats = Array.isArray(assistants) ? assistants : null;
  if (chats === null) checks.push(check('chat', 'A chat can work with your computer', 'unknown', 'The list of chats could not be read.'));
  else {
    const working = chats.filter(a => WORKING_SCOPES.every(s => a.scopes?.includes(s)));
    checks.push(working.length
      ? check('chat', 'A chat can work with your computer', 'ready', '', working.map(a => a.clientName))
      : check('chat', 'A chat can work with your computer', 'needed', chats.length
        ? 'Connect a chat again and tick: ' + WORKING_SCOPES.filter(s => !chats.some(a => a.scopes?.includes(s))).map(s => SCOPE_LABELS[s]).join(', ') + '.'
        : 'Add JACO to ChatGPT, Claude or another chat.'));

    // What each chat is still asking for: the permissions it lacks, named as the user ticks them.
    const missing = chats.map(a => ({ name: a.clientName, lacks: Object.keys(SCOPE_LABELS).filter(s => !a.scopes?.includes(s)) })).filter(a => a.lacks.length);
    if (missing.length) checks.push(check('permissions', 'Chats have the permissions they ask for', 'needed',
      'To give a chat more, connect it again and tick what it lacks. Leave it as it is if you chose this.',
      missing.map(a => `${a.name}: cannot ${a.lacks.map(s => SCOPE_LABELS[s]).join(', ')}`)));
    else if (chats.length) checks.push(check('permissions', 'Chats have the permissions they ask for', 'ready'));

    if (ownerQuota) {
      const old = chats.filter(a => a.quotaExempt !== true);
      checks.push(old.length
        ? check('quota', 'Your chats use the owner’s free calls', 'needed', 'These were connected before the owner quota existed. Connect each one again once; until then their calls can stop with QUOTA_EXCEEDED.', old.map(a => a.clientName))
        : check('quota', 'Your chats use the owner’s free calls', 'ready'));
    }

    const idle = chats.filter(a => Number.isFinite(a.lastUsedAt) && now / 1000 - a.lastUsedAt > IDLE_DAYS * 86400);
    if (idle.length) checks.push(check('idle', 'No forgotten chat access', 'needed',
      `Not used for over ${IDLE_DAYS} days. Remove access you no longer use.`, idle.map(a => a.clientName)));
  }

  const scored = checks.filter(c => c.state !== 'unknown');
  const ready = checks.filter(c => c.state === 'ready').length;
  return { checks, ready, total: checks.length, unknown: checks.length - scored.length,
    next: checks.find(c => c.state === 'needed') || null };
}
