import { randomInt, scryptSync, timingSafeEqual } from "node:crypto";

const PIN_LENGTH = 6;
const PIN_ALPHABET_LIMIT = 1_000_000;
const DIGEST_BYTES = 32;

export function generateCampaignPin(): string {
  return randomInt(0, PIN_ALPHABET_LIMIT)
    .toString()
    .padStart(PIN_LENGTH, "0");
}

export function campaignPinDigest(campaignId: string, pin: string): string {
  return scryptSync(pin, `swarm-voice:${campaignId}`, DIGEST_BYTES).toString(
    "hex",
  );
}

export function campaignPinDigestsMatch(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "hex");
  const rightBytes = Buffer.from(right, "hex");
  if (leftBytes.length !== rightBytes.length || leftBytes.length === 0) {
    return false;
  }
  return timingSafeEqual(leftBytes, rightBytes);
}
