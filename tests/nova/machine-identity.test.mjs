import test from 'node:test';
import assert from 'node:assert/strict';
import { readSystemMachineId, readMachineIdentity } from '../../runtime/src/server/connected/machineIdentity.mjs';

const GUID = '4C4C4544-0042-3510-8057-B2C04F4D4D31';
test('reads the system machine id on Windows, macOS and Linux, and says nothing when it cannot', async () => {
  assert.equal(await readSystemMachineId({ platform: 'win32', exec: async () => `\r\n    MachineGuid    REG_SZ    ${GUID}\r\n` }), GUID);
  assert.equal(await readSystemMachineId({ platform: 'darwin', exec: async () => `"IOPlatformUUID" = "${GUID}"` }), GUID);
  assert.equal(await readSystemMachineId({ platform: 'linux', read: async f => f === '/etc/machine-id' ? 'abcdef0123456789abcdef0123456789\n' : '' }), 'abcdef0123456789abcdef0123456789');
  assert.equal(await readSystemMachineId({ platform: 'win32', exec: async () => 'ERROR' }), '');
  assert.equal(await readSystemMachineId({ platform: 'linux', read: async () => { throw Error('ENOENT'); } }), '');
});
test('the machine id is a hash: stable, without the raw id, and different for a clone with another name', async () => {
  const options = { platform: 'win32', exec: async () => `MachineGuid REG_SZ ${GUID}` };
  const a = await readMachineIdentity({ ...options, hostname: 'DESKTOP-GBV9PUQ' });
  assert.equal(a.name, 'DESKTOP-GBV9PUQ');
  assert.match(a.machineId, /^[a-f0-9]{32}$/);
  assert.equal(JSON.stringify(a).includes(GUID.toLowerCase()), false);
  assert.deepEqual(await readMachineIdentity({ ...options, hostname: 'DESKTOP-GBV9PUQ' }), a);
  assert.notEqual((await readMachineIdentity({ ...options, hostname: 'CLONE' })).machineId, a.machineId);
  assert.equal((await readMachineIdentity({ platform: 'win32', exec: async () => '', hostname: 'X' })).machineId, '');
});
