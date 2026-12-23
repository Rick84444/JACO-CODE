// What Aura's missions do on this computer, step by step, for the operator's own JACO Link page: her own words before a
// step, the tool and its target, and what the receipt says afterwards. Read from the durable mission events, so nothing
// is shown that did not happen. Results, file contents and command output are not included.
import { safeCognitiveText } from '../../lib/cognitiveEvents.mjs';
import { scanTextForSecrets } from '../../../../agents/lib/repo-scan.mjs';

const MAX_ITEMS = 20, READ = 120;
const TOOL = /^[a-z0-9][a-z0-9_.:-]{0,59}$/i, ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const SECRET_PATH = /(^|[\\/])(\.env(\..*)?|\.npmrc|id_[a-z0-9]+|.*\.(pem|key|pfx|p12|kdbx))$/i;

/** output: also what a step printed. Only the window on this computer asks for it; it is never sent anywhere. */
export function readWork({ bus, after = null, secrets = [], output = false }) {
  const rows = bus.listEvents(READ).slice().sort((a, b) => a.seq - b.seq);
  const last = rows.at(-1)?.seq || 0;
  // The first read only says where "now" is. Old work is never replayed as if it happened again.
  if (!Number.isSafeInteger(after) || after < 0) return { cursor: last, items: [] };
  const clean = (value, max) => {
    const text = safeCognitiveText(typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '', max * 2, secrets);
    return scanTextForSecrets(text, '').length ? '[REDACTED]' : text.slice(0, max);
  };
  const targetOf = (data = {}) => {
    if (typeof data.command === 'string') return clean([data.command, ...(Array.isArray(data.args) ? data.args.slice(0, 16).map(String) : [])].join(' '), 160);
    if (typeof data.url === 'string') { try { return clean(new URL(data.url).host, 160); } catch { return ''; } }
    const file = [data.path, data.file, data.targetFilePath].find(v => typeof v === 'string') || '';
    return SECRET_PATH.test(file) ? '' : clean(file, 160);
  };
  // What Aura did with the mouse, the keyboard or a control. Typed text is counted, never repeated.
  const inputOf = (data = {}) => {
    const act = data.action && typeof data.action === 'object' ? data.action : data;
    const name = clean([act.selector?.name, act.name].find(v => typeof v === 'string'), 80);
    return [typeof act.type === 'string' && TOOL.test(act.type) ? act.type : '', name && `"${name}"`, typeof data.keys === 'string' && /^[a-z0-9+]{1,40}$/i.test(data.keys) ? data.keys : '',
      Number.isSafeInteger(data.x) && Number.isSafeInteger(data.y) ? `${data.x},${data.y}` : '', typeof act.text === 'string' ? `(${act.text.length})` : ''].filter(Boolean).join(' ');
  };
  const effectOf = e => e && typeof e === 'object' ? { clicked: clean(e.clicked?.name || e.clicked?.type, 80), field: clean(e.keyboardIn?.name || e.keyboardIn?.type, 80), text: /^[A-Z_]{3,20}$/.test(e.text || '') ? e.text : '' } : null;
  const items = [];
  let cursor = after;
  for (const row of rows) {
    if (row.seq <= after) continue;
    if (items.length >= MAX_ITEMS) break;
    cursor = row.seq;
    const mission = String(row.missionId || ''), p = row.payload || {};
    if (!ID.test(mission)) continue;
    const graph = String(bus.getMission(mission)?.metadata?.parent?.graphId || '');
    const base = { mission, ...(ID.test(graph) ? { graph } : {}) };
    if (row.type === 'NOVA_ACTION_STARTED' && TOOL.test(String(p.action?.type || '')))
      items.push({ ...base, kind: 'start', tool: p.action.type, target: targetOf(p.action.data) || inputOf(p.action.data), say: clean(p.say, 400) });
    else if (row.type === 'NOVA_ACTION_RESULT' && TOOL.test(String(p.type || '')))
      // "verified" only when the receipt itself proves it. Done without proof is said as exactly that.
      items.push({ ...base, kind: 'result', tool: p.type, state: p.outcomeUnknown === true ? 'unknown' : p.ok !== true ? 'failed' : p.verified === true ? 'verified' : 'unverified',
        ...(Number.isInteger(p.result?.exitCode) ? { exitCode: p.result.exitCode } : {}),
        ...(output ? { output: [p.result?.output, p.result?.stdout, p.result?.stderr, p.error, p.result?.error].filter(v => typeof v === 'string' && v).join('\n').slice(0, 20_000), effect: effectOf(p.result?.effect) } : {}) });
    else if (row.type === 'NOVA_PLANNING_RESULT' && p.completionProposed)
      items.push({ ...base, kind: 'answer', say: safeCognitiveText(typeof p.reason === 'string' ? p.reason : '', 3000, secrets) });
    else if (row.type === 'NOVA_PLANNING_RESULT' && p.error && bus.getMission(mission)?.status === 'BLOCKED') items.push({ ...base, kind: 'stopped', say: clean(p.error, 200) });
    else if (row.type === 'NOVA_CLAIM_CHECK') items.push({ ...base, kind: 'check', state: p.ok === true ? 'verified' : 'unverified' });
  }
  return { cursor: items.length >= MAX_ITEMS ? cursor : Math.max(cursor, last), items };
}
