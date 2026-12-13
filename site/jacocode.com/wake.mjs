// Wake-on-LAN coordination for JACO Link. The cloud never sends packets itself: it only picks another
// online JACO device of the same account on the same home network and asks it to send the magic packet.
// Which device can help is detected automatically; nothing here needs the user to name a helper.
export const WAKE_COOLDOWN_MS = 30_000;
export const WAKE_VERIFY_WINDOW_MS = 180_000;
const MAC = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/;
const SUBNET = /^(?:\d{1,3}\.){3}\d{1,3}\/(?:[8-9]|[12]\d|30)$/;
const ID = /^[A-Za-z0-9_-]{8,100}$/;
const LINKS = new Set(['ethernet', 'wifi', 'unknown']);
const tri = value => (value === true || value === false ? value : null);

export function validMac(value) {
  return typeof value === 'string' && MAC.test(value) && value !== '00:00:00:00:00:00' && value !== 'ff:ff:ff:ff:ff:ff' &&
    (parseInt(value.slice(0, 2), 16) & 1) === 0; // not a multicast address
}
export function validateWakeProfile(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'WAKE_PROFILE_INVALID' };
  const mac = String(value.mac || '').toLowerCase();
  if (!validMac(mac) || typeof value.subnet !== 'string' || !SUBNET.test(value.subnet) ||
      value.subnet.split('/')[0].split('.').some(part => Number(part) > 255)) return { ok: false, error: 'WAKE_PROFILE_INVALID' };
  const link = LINKS.has(value.link) ? value.link : 'unknown';
  return { ok: true, profile: { mac, subnet: value.subnet, link, wol: tri(value.wol), fastStartup: tri(value.fastStartup) } };
}
export function validateWakeRequest(value) {
  if (!value || value.type !== 'wake' || !ID.test(String(value.id || '')) || !ID.test(String(value.target || ''))) return { ok: false, error: 'WAKE_REQUEST_INVALID' };
  return { ok: true, id: value.id, target: value.target };
}
export function validateWakeSent(value) {
  if (!value || value.type !== 'wake_sent' || !ID.test(String(value.id || '')) || typeof value.sent !== 'boolean') return { ok: false };
  return { ok: true, id: value.id, sent: value.sent, error: typeof value.error === 'string' ? value.error.slice(0, 80) : undefined };
}
// A helper must be online, a different device, on the same subnet AND behind the same public address, so two
// homes that both use 192.168.1.0/24 are never mixed up. Wi-Fi helpers are accepted but ranked after cable.
export function pickHelpers(target, candidates) {
  return candidates
    .filter(c => c.deviceId !== target.deviceId && c.online && c.profile?.subnet === target.profile.subnet &&
      c.netId && c.netId === target.netId)
    .sort((a, b) => Number(b.profile.link === 'ethernet') - Number(a.profile.link === 'ethernet'));
}
export function wakeAdvice(profile) {
  if (!profile) return 'NO_PROFILE';
  if (profile.link === 'wifi') return 'WIFI_RARELY_WORKS';
  if (profile.wol === false) return 'WOL_DISABLED';
  if (profile.fastStartup === true) return 'FAST_STARTUP_ON';
  return 'OK';
}
