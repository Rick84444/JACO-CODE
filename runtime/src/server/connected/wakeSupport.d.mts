import type os from 'node:os';
export interface WakeProfile { mac: string; subnet: string; link: 'ethernet' | 'wifi' | 'unknown'; wol: boolean | null; fastStartup: boolean | null }
export interface WakeDeps {
  interfaces?: ReturnType<typeof os.networkInterfaces>;
  platform?: string;
  run?: (command: string, args: string[], options: object, callback: (error: Error | null, stdout: string) => void) => unknown;
  createSocket?: (type: 'udp4') => any;
}
export function magicPacket(mac: string): Buffer;
export function networkOf(address: string, netmask: string): { subnet: string; broadcast: string };
export function primaryInterface(interfaces?: ReturnType<typeof os.networkInterfaces>): { name: string; mac: string; subnet: string; broadcast: string } | null;
export function describeWake(deps?: WakeDeps): Promise<WakeProfile | null>;
export function sendMagicPacket(mac: string, options?: { broadcast?: string; createSocket?: WakeDeps['createSocket'] }): Promise<string[]>;
export function createWakeSupport(deps?: WakeDeps): { describe(): Promise<WakeProfile | null>; wake(mac: string): Promise<string[]> };
