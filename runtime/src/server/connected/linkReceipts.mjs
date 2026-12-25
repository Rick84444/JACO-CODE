// The latest receipts from chats (link-assistant actions), projected for the operator's
// own Gameboard. Same actions and same status derivation the chat harness reports through
// jaco_action_status, so Desktop and every chat show one receipt, not two truths.
// Projection only: file content, full paths and command output never leave the runtime.
// A missing mandateId or hash stays null and is shown as missing, never invented.
const SHA256 = /^[a-f0-9]{64}$/;

/**
 * @param {Array<any>} actions the runtime action store (pendingActions)
 * @param {(id:string)=>any} statusOf linkWorkspace.status: DONE/verified/afterHash/mandateId
 * @param {number} [limit]
 */
export function projectLinkReceipts(actions, statusOf, limit = 20) {
  if (!Array.isArray(actions)) return [];
  const cap = Math.max(1, Math.min(Number(limit) || 20, 50));
  return actions
    .filter(action => action?.source === 'link-assistant' && typeof action.id === 'string')
    .slice(-cap)
    .reverse()
    .map(action => {
      let status = null;
      try { status = statusOf(action.id); } catch { status = null; }
      return {
        actionId: action.id,
        createdAt: typeof action.createdAt === 'string' ? action.createdAt : null,
        type: typeof action.type === 'string' ? action.type : null,
        label: String(action.label || '').slice(0, 240),
        status: typeof status?.status === 'string' ? status.status : 'UNKNOWN',
        verified: status?.verified === true,
        sha256: SHA256.test(status?.afterHash || '') ? status.afterHash : null,
        mandateId: typeof status?.mandateId === 'string' ? status.mandateId
          : typeof action.mandateId === 'string' ? action.mandateId : null,
        path: typeof status?.path === 'string' ? status.path
          : typeof action.targetFilePath === 'string' ? action.targetFilePath : null,
        bytes: Number.isInteger(status?.bytes) ? status.bytes : null,
      };
    });
}

// Durable receipt ledger: append-only JSONL beside the grant file
// (.jaco/state/link-receipts.jsonl). Receipts used to live only in the
// in-memory pendingActions list, so a restart or upgrade turned a DONE
// receipt into NOT_FOUND. Only the sanitized record below is persisted:
// never file content, full paths, command output or mission goal text.
// A missing mandateId/hash/bytes stays null and is shown as missing;
// an unknown status stays UNKNOWN and is never projected as green.
import fs from 'node:fs';
import path from 'node:path';

const str = (value, cap = 240) => typeof value === 'string' && value ? value.slice(0, cap) : null;
const hashOrNull = value => SHA256.test(value || '') ? value : null;
const intOrNull = value => Number.isInteger(value) && value >= 0 ? value : null;
const codeOrNull = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{2,80}$/.test(value) ? value : null;
// Relative workspace path only; an absolute path is reduced to its basename.
const relPathOrNull = value => {
  if (typeof value !== 'string' || !value) return null;
  const shown = value.replace(/\\/g, '/');
  return (path.isAbsolute(value) || /^[A-Za-z]:\//.test(shown) ? shown.split('/').pop() : shown).slice(0, 300) || null;
};

export function sanitizeLinkReceipt(action) {
  if (!action || action.source !== 'link-assistant' || typeof action.id !== 'string' || !action.id) return null;
  const r = action.result && typeof action.result === 'object' ? action.result : {};
  return {
    id: action.id,
    source: 'link-assistant',
    createdAt: str(action.createdAt, 40),
    type: str(action.type, 60),
    label: str(action.label) || '',
    status: str(action.status, 60),
    targetFilePath: relPathOrNull(action.targetFilePath),
    mandateId: str(action.mandateId, 120) || str(r.mandateId, 120),
    missionId: str(action.missionId, 120),
    command: str(action.command, 60),
    result: {
      success: r.success === true,
      verified: r.verified === true,
      independentlyReadBack: r.independentlyReadBack === true,
      beforeHash: hashOrNull(r.beforeHash),
      afterHash: hashOrNull(r.afterHash),
      bytes: intOrNull(r.bytes),
      exitCode: Number.isInteger(r.exitCode) ? r.exitCode : null,
      truncated: r.truncated === true,
      error: codeOrNull(r.error) || codeOrNull(r.output),
      pid: intOrNull(r.pid),
      birthId: typeof r.birthId==='string'&&/^\d{12,20}$/.test(r.birthId)?r.birthId:null,
      name: str(r.name, 120),
      ramMbBefore: typeof r.ramMbBefore === 'number' && Number.isFinite(r.ramMbBefore) ? r.ramMbBefore : null,
      result: str(r.result, 60),
      state: str(r.state, 60),
      at: str(r.at, 40),
      version: str(r.version, 60),
      heartbeat: str(r.heartbeat, 60),
    },
  };
}

// Receipts are kept per action id, newest wins. The whole ledger is read at start: a
// line-count window silently dropped every action older than the last 1000 appends,
// so an earlier receipt answered NOT_FOUND after a restart while its file was intact.
const MAX_IDS = 20_000;
const COMPACT_RATIO = 3;

/** Append-only durable store. Broken lines are skipped, never fatal and
 *  never invented into a receipt. Latest record per action id wins. */
export function createLinkReceiptStore(file) {
  const byId = new Map();
  let lines = 0;
  let needsDelimiter = false;
  try {
    if (!file) throw new Error('no ledger file');
    const contents = fs.readFileSync(file, 'utf8');
    needsDelimiter = contents.length > 0 && !contents.endsWith('\n');
    for (const line of contents.split('\n')) {
      if (!line) continue;
      lines++;
      let record = null;
      try { record = sanitizeLinkReceipt(JSON.parse(line)); } catch { record = null; }
      if (record) { byId.delete(record.id); byId.set(record.id, record); }
    }
    while (byId.size > MAX_IDS) byId.delete(byId.keys().next().value);
    // Superseded status lines are rewritten away, atomically, so the read stays proportional to receipts.
    if (byId.size && lines > COMPACT_RATIO * byId.size) {
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, [...byId.values()].map(r => JSON.stringify(r)).join('\n') + '\n', { mode: 0o600 });
      fs.renameSync(temp, file);
      needsDelimiter = false;
    }
  } catch { /* no ledger yet: first receipt creates it */ }
  return {
    file,
    append(action) {
      const record = sanitizeLinkReceipt(action);
      if (!record) return null;
      if (file) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // On startup (or a failed append) an unterminated partial JSON record
        // may remain. Delimit it once in the single-writer ledger.
        try {
          fs.appendFileSync(file, (needsDelimiter ? '\n' : '') + JSON.stringify(record) + '\n', { mode: 0o600 });
          needsDelimiter = false;
        } catch (error) {
          needsDelimiter = true;
          throw error;
        }
      }
      byId.delete(record.id);
      byId.set(record.id, record);
      return record;
    },
    get: id => byId.get(String(id ?? '')) || null,
    list: () => [...byId.values()],
  };
}
