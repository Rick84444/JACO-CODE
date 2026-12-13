// Wake-on-LAN support for this computer: describe how it can be woken, and wake another computer of the same
// account when JACO Link asks. Only a magic packet is sent; nothing else is reachable through this path.
import os from 'node:os';
import dgram from 'node:dgram';
import { execFile } from 'node:child_process';
import { validMac } from '../../../../site/jacocode.com/wake.mjs';

export function magicPacket(mac) {
  if (!validMac(mac)) throw Error('WAKE_MAC_INVALID');
  const bytes = Buffer.from(mac.replaceAll(':', ''), 'hex');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => bytes)]);
}
const toInt = ip => ip.split('.').reduce((n, part) => (n << 8 | Number(part)) >>> 0, 0);
const toIp = n => [24, 16, 8, 0].map(shift => (n >>> shift) & 255).join('.');
export function networkOf(address, netmask) {
  const mask = toInt(netmask);
  const prefix = mask.toString(2).replaceAll('0', '').length;
  const network = (toInt(address) & mask) >>> 0;
  return { subnet: `${toIp(network)}/${prefix}`, broadcast: toIp((network | (~mask >>> 0)) >>> 0) };
}
// The interface a home router hands out: first non-internal IPv4 that is a private address.
export function primaryInterface(interfaces = os.networkInterfaces()) {
  const private4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
  for (const [name, list] of Object.entries(interfaces)) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal && private4.test(item.address) && validMac(String(item.mac || '').toLowerCase()))
        return { name, mac: item.mac.toLowerCase(), ...networkOf(item.address, item.netmask) };
    }
  }
  return null;
}
const runJson = (command, args, run = execFile, timeout = 8000) => new Promise(resolve => {
  run(command, args, { timeout, windowsHide: true }, (error, stdout) => {
    if (error) return resolve(null);
    try { resolve(JSON.parse(String(stdout))); } catch { resolve(null); }
  });
});
// Windows tells us whether the adapter accepts magic packets and whether Fast Startup (which breaks wake from
// "off") is on. The BIOS setting cannot be read; it is only proven by a real wake.
export async function describeWake({ interfaces, platform = process.platform, run } = {}) {
  const primary = primaryInterface(interfaces);
  if (!primary) return null;
  let link = 'unknown', wol = null, fastStartup = null;
  if (platform === 'win32') {
    const script = `$n='${primary.name.replace(/[^A-Za-z0-9 ._-]/g, '')}';` +
      `$a=Get-NetAdapter -Name $n -ErrorAction SilentlyContinue;` +
      `$p=Get-NetAdapterPowerManagement -Name $n -ErrorAction SilentlyContinue;` +
      `$f=(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power' -ErrorAction SilentlyContinue).HiberbootEnabled;` +
      `@{media=[string]$a.PhysicalMediaType;wol=[string]$p.WakeOnMagicPacket;fast=$f}|ConvertTo-Json -Compress`;
    const info = await runJson('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], run);
    if (info) {
      link = /802\.3|ethernet/i.test(info.media || '') ? 'ethernet' : /802\.11|wireless|native/i.test(info.media || '') ? 'wifi' : 'unknown';
      wol = /enabled/i.test(info.wol || '') ? true : /disabled/i.test(info.wol || '') ? false : null;
      fastStartup = info.fast === 1 ? true : info.fast === 0 ? false : null;
    }
  } else if (/^(wl|wlan)/i.test(primary.name)) link = 'wifi';
  else if (/^(en|eth)/i.test(primary.name)) link = 'ethernet';
  return { mac: primary.mac, subnet: primary.subnet, link, wol, fastStartup };
}
export function sendMagicPacket(mac, { broadcast, createSocket = dgram.createSocket } = {}) {
  const packet = magicPacket(mac);
  const targets = [...new Set([broadcast, '255.255.255.255'].filter(Boolean))];
  return new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    let left = targets.length * 2;
    const finish = error => { try { socket.close(); } catch { /* closed */ } error ? reject(error) : resolve(targets); };
    socket.once('error', finish);
    socket.bind(0, () => {
      try { socket.setBroadcast(true); } catch (error) { return finish(error); }
      for (const target of targets) for (const port of [9, 7]) {
        socket.send(packet, port, target, error => { if (error) return finish(error); if (--left === 0) finish(); });
      }
    });
  });
}
export function createWakeSupport(deps = {}) {
  return {
    describe: () => describeWake(deps),
    async wake(mac) {
      const primary = primaryInterface(deps.interfaces);
      return sendMagicPacket(mac, { broadcast: primary?.broadcast, createSocket: deps.createSocket });
    },
  };
}
