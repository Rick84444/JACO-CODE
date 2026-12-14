// Who this computer is, for JACO Link: its real name and a stable machine id.
// The id is a hash of the operating system's machine id and the computer name. The raw operating system id never
// leaves the computer, and cloned virtual machines (same system id, different name) do not look like one machine.
// When the same computer pairs again after a reinstall, jacocode.com uses the id to replace the old pairing.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';

const run = (file, args) => new Promise(resolve => {
  execFile(file, args, { timeout: 5000, windowsHide: true }, (error, stdout) => resolve(error ? '' : String(stdout)));
});

/** The operating system's own machine id, or '' when it cannot be read. */
export async function readSystemMachineId({ platform = process.platform, exec = run, read = file => readFile(file, 'utf8') } = {}) {
  try {
    if (platform === 'win32') {
      const out = await exec('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid']);
      return /MachineGuid\s+REG_SZ\s+([0-9A-Fa-f-]{8,64})/.exec(out)?.[1] || '';
    }
    if (platform === 'darwin') {
      const out = await exec('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
      return /"IOPlatformUUID"\s*=\s*"([0-9A-Fa-f-]{8,64})"/.exec(out)?.[1] || '';
    }
    for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      const id = String(await read(file).catch(() => '')).trim();
      if (/^[0-9a-f]{16,64}$/i.test(id)) return id;
    }
  } catch { /* No stable id: the computer is still usable, it just cannot replace an older pairing. */ }
  return '';
}

/** {name, machineId}. machineId is '' when the system id is not available. */
export async function readMachineIdentity({ hostname = os.hostname(), ...options } = {}) {
  const name = String(hostname || '').trim().slice(0, 64);
  const system = await readSystemMachineId(options);
  const machineId = system && name
    ? createHash('sha256').update(`jaco-link-machine/v1|${system.toLowerCase()}|${name.toLowerCase()}`).digest('hex').slice(0, 32)
    : '';
  return { name, machineId };
}
