// The operator's standing local access for assistant computer tools (shell, file edits, processes).
// It is ON from the start: the operator chose that chat can act on this computer without a separate
// mandate. It stays the operator's own switch: turned off from the operator's local page or with
// JACO_LINK_STANDING_ACCESS=0, never by an assistant. A change takes effect on the next call.
// Dangerous patterns, secrets, .git and JACO state stay refused by the tools themselves.
import fs from 'node:fs';
import path from 'node:path';

/** @param {{ file: string, env?: Record<string, string|undefined>, now?: () => string }} options */
export function createLinkStandingAccess({ file, env = process.env, now = () => new Date().toISOString() }) {
  // An absent file is a first install (on). A saved choice that cannot be read fails closed (off).
  const read = () => {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); }
    catch (error) { return error?.code === 'ENOENT' ? {} : { enabled: false, unreadable: true }; }
    try { const value = JSON.parse(text); return value && typeof value === 'object' && !Array.isArray(value) ? value : { enabled: false, unreadable: true }; }
    catch { return { enabled: false, unreadable: true }; }
  };
  const fromEnv = () => env.JACO_LINK_STANDING_ACCESS === '1' ? true : env.JACO_LINK_STANDING_ACCESS === '0' ? false : null;
  const enabled = () => fromEnv() ?? (read().enabled !== false);
  return {
    enabled,
    status() {
      const state = read();
      const source = fromEnv() !== null ? 'env' : typeof state.enabled === 'boolean' ? 'operator' : 'default';
      return { enabled: enabled(), source: state.unreadable && fromEnv() === null ? 'unreadable' : source, changedAt: state.changedAt || null };
    },
    /** Only the operator's own page calls this. */
    set(enabled) {
      if (fromEnv() !== null && fromEnv() !== (enabled === true)) throw Object.assign(new Error('STANDING_ACCESS_SET_BY_ENV'), { status: 409 });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ enabled: enabled === true, changedAt: now(), changedBy: 'operator-local-page' }), { mode: 0o600 });
      fs.renameSync(tmp, file);
      return this.status();
    },
  };
}
