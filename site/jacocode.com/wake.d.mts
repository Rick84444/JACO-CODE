export const WAKE_COOLDOWN_MS: number;
export const WAKE_VERIFY_WINDOW_MS: number;
export interface WakeProfile { mac: string; subnet: string; link: 'ethernet' | 'wifi' | 'unknown'; wol: boolean | null; fastStartup: boolean | null }
export function validMac(value: unknown): boolean;
export function validateWakeProfile(value: unknown): { ok: true; profile: WakeProfile } | { ok: false; error: string };
export function validateWakeRequest(value: unknown): { ok: true; id: string; target: string } | { ok: false; error: string };
export function validateWakeSent(value: unknown): { ok: true; id: string; sent: boolean; error?: string } | { ok: false };
export function pickHelpers<T extends { deviceId: string; online: boolean; netId?: string; profile?: { subnet: string; link: string } | null }>(
  target: { deviceId: string; profile: { subnet: string }; netId?: string }, candidates: T[]): T[];
export function wakeAdvice(profile: { link?: string; wol?: boolean | null; fastStartup?: boolean | null } | null | undefined): string;
