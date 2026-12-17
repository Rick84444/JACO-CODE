// Release gate (Dick, 2026-12-15): no avatar at all rather than the old fallback.
// The portrait model stays OFF until the correct Blender Aura is pinned here by
// SHA-256 and the loaded model is verified against that hash. Until then every
// surface must show the visible reason instead of silently loading a fallback
// (V40/V31/particle field). Call and voice do not depend on the portrait.
export const AURA_AVATAR_EXPECTED_SHA256 = null;

export function auraAvatarGate({ expectedSha256 = AURA_AVATAR_EXPECTED_SHA256, verifiedSha256 = null } = {}) {
  if (!expectedSha256) return { enabled: false, reason: 'not-hash-verified' };
  if (!verifiedSha256 || String(verifiedSha256).toLowerCase() !== String(expectedSha256).toLowerCase()) {
    return { enabled: false, reason: 'hash-mismatch' };
  }
  return { enabled: true, reason: 'hash-verified' };
}
