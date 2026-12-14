// One location for legacy Aura state. Installed binaries are immutable under Program Files;
// ledgers, memory, chat history and generated skills belong to the operator's workspace.
// The canonical Continuum store remains authoritative; this only preserves legacy files.
import path from 'node:path';

export function auraLegacyStateRoot(env = process.env, cwd = process.cwd()) {
  if (env.JACO_INSTALLED === '1') {
    const data = String(env.JACO_DATA_DIR || '').trim();
    if (!data || !path.isAbsolute(data)) throw new Error('INSTALLED_DATA_ROOT_REQUIRED');
    const install = String(env.JACO_INSTALL_ROOT || env.JACO_RELEASE_ROOT || cwd);
    const relative = path.relative(path.resolve(install), path.resolve(data));
    if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
      throw new Error('INSTALLED_DATA_ROOT_MUST_BE_OUTSIDE_PACKAGE');
    }
    return path.resolve(data);
  }
  const configured = String(env.JACO_WORKSPACE_ROOT || env.JACO_DATA_DIR || '').trim();
  return path.resolve(configured || cwd);
}

export function auraLegacyStatePath(...segments) {
  return path.join(auraLegacyStateRoot(), '.jaco', ...segments);
}
