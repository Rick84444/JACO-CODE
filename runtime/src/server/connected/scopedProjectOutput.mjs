// Local create-only project output pilot. Not a Link route or approval issuer.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const LIMIT = 8192;
const ID = /^[A-Za-z0-9_-]{8,100}$/;
const HEX = /^[0-9a-f]{64}$/;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const sha = data => createHash('sha256').update(data).digest('hex');
const isId = v => typeof v === 'string' && ID.test(v);
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

function directory(p) {
  fs.mkdirSync(p, { recursive: false, mode: 0o700 });
}
function checkedDir(p, create = true) {
  if (create) try { directory(p); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const stat = fs.lstatSync(p);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(fs.realpathSync(p), p)) fail('OUTPUT_DIRECTORY_UNVERIFIED');
  return p;
}
function createBytes(file, bytes) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function readSafe(file, limit) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > limit ||
      !samePath(fs.realpathSync(file), file)) fail('OUTPUT_READBACK_INVALID');
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || before.dev !== stat.dev || before.ino !== stat.ino || stat.size > limit) fail('OUTPUT_READBACK_INVALID');
    const buf = Buffer.alloc(limit + 1);
    let at = 0;
    for (let n; at < buf.length && (n = fs.readSync(fd, buf, at, buf.length - at, null)) > 0;) at += n;
    if (at > limit || at !== stat.size) fail('OUTPUT_READBACK_INVALID');
    return buf.subarray(0, at);
  } finally { fs.closeSync(fd); }
}

export function createScopedProjectOutput({ stateRoot, resolveOperatorGrant, now = Date.now, enabled = false }) {
  // The trusted host supplies stateRoot and grant lookup, never MCP tool arguments.
  return {
    create(identity, input) {
      if (!enabled) fail('OUTPUT_PILOT_OFF');
      const { accountId, deviceId, projectId, clientId } = identity || {};
      if (![accountId, deviceId, projectId, clientId].every(isId)) fail('OUTPUT_IDENTITY_REQUIRED');
      const { requestId, text } = input || {};
      if (!isId(requestId) || typeof text !== 'string' || !text.length || text.length > LIMIT ||
          Object.keys(input).some(k => k !== 'requestId' && k !== 'text')) fail('OUTPUT_INPUT_INVALID');
      const bytes = Buffer.from(text, 'utf8');
      if (bytes.length > LIMIT || bytes.includes(0) || bytes.toString('utf8') !== text) fail('OUTPUT_INPUT_INVALID');
      const scope = { accountId, deviceId, projectId, clientId, operation: 'project_output.create' };
      const assertGrant = expectedRevision => {
        const grant = resolveOperatorGrant?.(Object.freeze({ ...scope }));
        if (grant?.active !== true || grant?.operatorAuthorized !== true ||
            !Object.entries(scope).every(([k, v]) => grant[k] === v) ||
            !Number.isSafeInteger(grant.revision) || grant.revision < 1 ||
            (expectedRevision !== undefined && grant.revision !== expectedRevision) ||
            !Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= now()) fail('OUTPUT_GRANT_REQUIRED');
        return grant.revision;
      };
      const revision = assertGrant();
      if (typeof stateRoot !== 'string' || !path.isAbsolute(stateRoot)) fail('OUTPUT_DIRECTORY_UNVERIFIED');
      const base = checkedDir(path.resolve(stateRoot), false);
      const project = checkedDir(path.join(checkedDir(path.join(base, 'project-outputs')), sha(JSON.stringify([accountId, deviceId, projectId]))));
      const key = sha(JSON.stringify([accountId, deviceId, projectId, clientId, requestId]));
      const digest = sha(bytes);
      const journal = path.join(project, key + '.pending.json');
      const done = path.join(project, key + '.receipt.json');
      const target = path.join(project, key + '.txt');
      try { createBytes(journal, JSON.stringify({ digest, action: key })); }
      catch (e) {
        if (e.code !== 'EEXIST') throw e;
        let pending;
        try { pending = JSON.parse(readSafe(journal, 1024)); } catch { return { actionId: key, status: 'UNKNOWN' }; }
        if (pending.action !== key || pending.digest !== digest) fail('OUTPUT_REQUEST_CONFLICT');
        try {
          const receipt = JSON.parse(readSafe(done, 1024));
          if (receipt.status === 'VERIFIED' && receipt.actionId === key && receipt.sha256 === digest &&
              receipt.bytes === bytes.length && HEX.test(receipt.sha256) && sha(readSafe(target, LIMIT)) === digest) return receipt;
        } catch { /* Missing/unverified completion is never retried. */ }
        return { actionId: key, status: 'UNKNOWN' };
      }
      const temp = path.join(project, '.writing-' + randomUUID());
      try {
        createBytes(temp, bytes);
        assertGrant(revision);
        checkedDir(project, false);
        fs.linkSync(temp, target); // atomic create-only, refuses an existing path
        fs.unlinkSync(temp);
        const observed = readSafe(target, LIMIT);
        if (!observed.equals(bytes)) fail('OUTPUT_READBACK_MISMATCH');
        const receipt = { actionId: key, status: 'VERIFIED', sha256: sha(observed), bytes: observed.length };
        createBytes(done, JSON.stringify(receipt));
        return receipt;
      } catch {
        return { actionId: key, status: 'UNKNOWN' };
      } finally { try { fs.unlinkSync(temp); } catch {} }
    },
  };
}
