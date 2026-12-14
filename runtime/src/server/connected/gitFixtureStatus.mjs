import path from 'node:path';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Narrow fixture contract, not general Git status: index v2, SHA-1, exactly one
// regular tracked file. No Git process, config, hooks, attributes, or object DB.
const fileName = 'fixture.txt';
const MAX_BYTES = 16 * 1024;
const ENTRY_BYTES = Math.ceil((62 + fileName.length + 1) / 8) * 8;
const INDEX_BYTES = 12 + ENTRY_BYTES + 20;
const statOptions = { bigint: true };
const FAILED = 'JACO_GIT_FIXTURE_UNAVAILABLE';

const sameId = (a, b) => a.ino > 0n && a.ino === b.ino && a.dev === b.dev;
const normalized = p => process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p);
const samePath = (a, b) => normalized(a) === normalized(b);
const stable = (a,b) => sameId(a,b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
function refuse() { throw Error(FAILED); }
const digest = value => createHash('sha1').update(value).digest();

function configuredRoot(value) {
  if (typeof value !== 'string' || value.includes('\0') || /^(?:\\\\|\/\/)/.test(value) || !path.isAbsolute(value)) return null;
  const root = path.resolve(value);
  return samePath(root, path.parse(root).root) ? null : root;
}

async function safeDirectory(dir) {
  let prefix = path.parse(dir).root;
  for (const component of path.relative(prefix, dir).split(path.sep)) {
    prefix = path.join(prefix, component);
    const st = await lstat(prefix, statOptions);
    if (!st.isDirectory() || st.isSymbolicLink() || st.ino <= 0n) refuse();
  }
  if (!samePath(await realpath(dir), dir)) refuse();
  return lstat(dir, statOptions);
}

async function readFile(file, limit, missingOk = false) {
  let before;
  try { before = await lstat(file, statOptions); }
  catch (error) {
    if (missingOk && error?.code === 'ENOENT') return null;
    throw error;
  }
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n ||
      before.size > BigInt(limit) || !samePath(await realpath(file),file)) refuse();
  const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = await fd.stat(statOptions);
    if (!opened.isFile() || !stable(before, opened) || opened.nlink !== 1n || !samePath(await realpath(file),file)) refuse();
    const buf = Buffer.alloc(limit + 1);
    let offset = 0;
    for (;;) {
      const { bytesRead } = await fd.read(buf, offset, buf.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
      if (offset > limit) refuse();
    }
    const after = await fd.stat(statOptions);
    if (!stable(opened, after) || after.nlink !== 1n || !stable(after, await lstat(file,statOptions)) ||
        BigInt(offset) !== after.size || !samePath(await realpath(file),file)) refuse();
    return buf.subarray(0,offset);
  } finally { await fd.close(); }
}

function expectedBlob(index) {
  if (index.length !== INDEX_BYTES || index.toString('ascii', 0, 4) !== 'DIRC' ||
      index.readUInt32BE(4) !== 2 || index.readUInt32BE(8) !== 1 ||
      !digest(index.subarray(0, -20)).equals(index.subarray(-20))) refuse();
  const entry = index.subarray(12, -20);
  if (![0o100644,0o100755].includes(entry.readUInt32BE(24)) || entry.readUInt16BE(60) !== fileName.length ||
      !entry.subarray(62,62+fileName.length).equals(Buffer.from(fileName)) ||
      entry.subarray(62+fileName.length).some(byte => byte !== 0)) refuse();
  const oid = entry.subarray(40,60);
  if (oid.every(byte => byte === 0)) refuse();
  return oid;
}

/** Host-only, local operator configuration. The caller cannot supply a path. */
export function createGitFixtureStatus({ fixtureRoot } = {}) {
  const root = configuredRoot(fixtureRoot);
  return async function fixtureStatus(args) {
    if (!root || !args || Object.getPrototypeOf(args) !== Object.prototype || Reflect.ownKeys(args).length !== 0)
      return {ok:false,error:FAILED};
    try {
      const gitDir = path.join(root,'.git'), indexPath = path.join(gitDir,'index'), file = path.join(root,fileName);
      const rootBefore = await safeDirectory(root), gitBefore = await safeDirectory(gitDir);
      const index = await readFile(indexPath, INDEX_BYTES);
      const oid = expectedBlob(index);
      const data = await readFile(file, MAX_BYTES, true);
      // Reject in-flight metadata replacement instead of guessing from a stale index.
      if (!index.equals(await readFile(indexPath, INDEX_BYTES)) ||
          !sameId(rootBefore, await safeDirectory(root)) || !sameId(gitBefore, await safeDirectory(gitDir))) refuse();
      const blob = data === null ? null : createHash('sha1').update('blob ' + data.length + '\0').update(data).digest();
      return {ok:true,data:{status:blob === null ? 'MISSING' : blob.equals(oid) ? 'CLEAN' : 'MODIFIED'}};
    } catch { return {ok:false,error:FAILED}; }
  };
}
