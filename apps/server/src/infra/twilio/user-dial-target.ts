import { normalizeEndpointAddress } from "@swarm-voice/contracts";
import { PolicyViolationError } from "../errors.js";

/**
 * Resolves a dispatcher endpoint to the exact Twilio `To` target.
 *
 * Phones dial as E.164 and SIP endpoints dial as their canonical `sip:` URI.
 * An address that is neither is rejected here, before Twilio can answer 400.
 */
export function resolveUserDialTarget(raw: string): string {
  const normalized = normalizeEndpointAddress(raw);
  if (normalized === null) {
    throw new PolicyViolationError(
      "Cannot dial an address that is not a valid phone number or SIP URI",
      { address: raw },
    );
  }
  return normalized.address;
}
