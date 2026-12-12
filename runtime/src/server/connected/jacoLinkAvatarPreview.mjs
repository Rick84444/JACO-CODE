import fs from 'node:fs';
import path from 'node:path';

export const MAX_LINK_AVATAR_BYTES = 96 * 1024;
const MAX_SIDE = 768;

function stillWebPDimensions(bytes) {
  // A single, metadata-free VP8/VP8L chunk only. No animation, external data,
  // metadata or large canvas can enter this deliberately small Link projection.
  if (!Buffer.isBuffer(bytes) || bytes.length < 26 || bytes.length > MAX_LINK_AVATAR_BYTES) return null;
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP'
    || bytes.readUInt32LE(4) !== bytes.length - 8) return null;
  const length = bytes.readUInt32LE(16);
  if (length + (length % 2) + 20 !== bytes.length) return null;
  const kind = bytes.toString('ascii', 12, 16);
  let width, height;
  if (kind === 'VP8 ' && length >= 10 && !(bytes[20] & 1)
    && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
    width = bytes.readUInt16LE(26) & 0x3fff;
    height = bytes.readUInt16LE(28) & 0x3fff;
  } else if (kind === 'VP8L' && length >= 5 && bytes[20] === 0x2f) {
    const bits = bytes.readUInt32LE(21);
    if ((bits >>> 29) !== 0) return null;
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  } else return null;
  return width >= 1 && width <= MAX_SIDE && height >= 1 && height <= MAX_SIDE
    ? {width, height} : null;
}

export function linkAvatarPreview(workspaceRoot, enabled, io = fs) {
  if (!enabled) return {success:true, state:'DISABLED'};
  let fd;
  try {
    const root = io.realpathSync(workspaceRoot);
    const file = path.join(root, '.jaco', 'link', 'aura-preview.webp');
    if (path.relative(file, io.realpathSync(file)) !== '') return {success:true, state:'INVALID'};
    const expected = io.lstatSync(file);
    if (!expected.isFile() || expected.nlink !== 1 || expected.size < 26 || expected.size > MAX_LINK_AVATAR_BYTES)
      return {success:true, state:'INVALID'};
    fd = io.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const actual = io.fstatSync(fd);
    if (!actual.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino
      || actual.nlink !== 1 || actual.size !== expected.size) return {success:true, state:'INVALID'};
    const bytes = Buffer.alloc(actual.size);
    for (let offset = 0; offset < bytes.length;) {
      const got = io.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (got < 1) return {success:true, state:'INVALID'};
      offset += got;
    }
    const after = io.fstatSync(fd);
    if (after.size !== actual.size || after.mtimeMs !== actual.mtimeMs) return {success:true, state:'INVALID'};
    const dimensions = stillWebPDimensions(bytes);
    if (!dimensions) return {success:true,state:'INVALID'};
    return {success:true,state:'READY',mime:'image/webp',...dimensions,base64:bytes.toString('base64')};
  } catch (error) {
    return {success:true,state:error?.code === 'ENOENT' ? 'ABSENT' : 'INVALID'};
  } finally { if (fd !== undefined) { try { io.closeSync(fd); } catch { /* no preview file details leave the host */ } } }
}
