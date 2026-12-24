import fs from 'node:fs/promises';
import path from 'node:path';

const services = ['workplace', 'runtime', 'seer', 'nova', 'remote', 'a2a', 'cdp', 'novaBridge', 'gateway', 'ollama'];
const launcherStates = new Set(['READY', 'STARTING', 'DEGRADED', 'BLOCKED']);
const serviceStates = new Set(['READY', 'STARTING', 'UNAVAILABLE', 'UNREACHABLE', 'FAILED', 'BLOCKED']);
const linkStates = new Set(['CONNECTED', 'NOT_PAIRED', 'AWAITING_ACCOUNT_APPROVAL', 'CONNECTING', 'RECONNECTING', 'PAIRING_ERROR', 'PAIRING_RETRY', 'PAIRING_EXPIRED', 'AUTH_REQUIRED', 'REVOKED', 'DISCONNECTED', 'STOPPED']);

export function projectStartupChecklist(launcher, link, disabled = false) {
  const valid = launcher?.schema === 'jaco.local-startup/v1' && launcherStates.has(launcher.state);
  const observed = valid && typeof launcher.observedAt === 'string' ? Date.parse(launcher.observedAt) : NaN;
  const rows = valid && Array.isArray(launcher.services) ? launcher.services : [];
  return {
    launcher: {
      state: valid ? launcher.state : 'UNKNOWN',
      observedAt: Number.isFinite(observed) ? new Date(observed).toISOString() : null,
      services: services.flatMap(id => {
        const match = rows.find(row => row?.id === id);
        return match ? [{ id, state: serviceStates.has(match.state) ? match.state : 'UNKNOWN' }] : [];
      }),
    },
    link: { state: disabled ? 'DISABLED' : !link ? 'UNAVAILABLE' : linkStates.has(link.state) ? link.state : 'UNKNOWN' },
  };
}

export async function readStartupChecklist(root, link, disabled = false) {
  let launcher = null;
  try {
    const file = await fs.open(path.join(root, 'logs', 'startup', 'status.json'), 'r');
    try {
      const bound = 64 * 1024;
      const bytes = Buffer.alloc(bound + 1);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead <= bound) launcher = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8'));
    } finally { await file.close(); }
  } catch { /* Missing, invalid and unreadable evidence remain unknown. */ }
  return projectStartupChecklist(launcher, link, disabled);
}
