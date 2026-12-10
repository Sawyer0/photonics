import { createHash, randomInt, timingSafeEqual } from "node:crypto";

const PIN_MIN = 1_000;
const PIN_MAX = 9_999;

export function generateCampaignPin(): string {
  return randomInt(PIN_MIN, PIN_MAX + 1).toString();
}

/**
 * Returns the SHA-256 hex digest of a campaign PIN. The campaign ID is mixed
 * in as a domain separator so the same PIN maps to different digests across
 * campaigns; plaintext PINs are never persisted.
 */
export function campaignPinDigest(campaignId: string, pin: string): string {
  return createHash("sha256")
    .update(`swarm-voice:${campaignId}:${pin}`)
    .digest("hex");
}

export function campaignPinDigestsMatch(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  if (leftBytes.length !== rightBytes.length || leftBytes.length === 0) {
    return false;
  }
  return timingSafeEqual(leftBytes, rightBytes);
}
