export const AURA_AVATAR_EXPECTED_SHA256: string | null;
export function auraAvatarGate(options?: { expectedSha256?: string | null; verifiedSha256?: string | null }): { enabled: boolean; reason: string };
