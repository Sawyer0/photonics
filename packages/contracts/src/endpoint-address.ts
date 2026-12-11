/**
 * Canonical phone and SIP endpoint addresses.
 *
 * A dispatcher can be reached over the PSTN or over a SIP softphone, so every
 * inbound `From` and every outbound dial target is normalized to one of two
 * shapes before it is compared or sent to Twilio:
 *
 * - `phone`: E.164 with a leading `+`, e.g. `+15108675309`.
 * - `sip`: a `sip:` URI with a lower-cased host, e.g. `sip:dispatcher@pbx.example.com`.
 *
 * `sips:` is intentionally rejected (Twilio does not accept it); the TLS leg is
 * expressed as `sip:...;transport=tls` on the trunk origination URI instead.
 */
export type EndpointKind = "phone" | "sip";

export interface NormalizedEndpointAddress {
  readonly kind: EndpointKind;
  readonly address: string;
}

const E164_PATTERN = /^\+[1-9]\d{1,14}$/;
const SIP_URI_PATTERN = /^sip:([^@\s;>]+)@([^@\s;>]+)$/i;
const PHONE_FORMATTING = /[\s().-]/g;
const DIGITS_ONLY = /^\+?\d+$/;

function stripEnvelope(raw: string): string {
  return raw
    .trim()
    .replace(/^[<"']+/, "")
    .replace(/[>"']+$/, "")
    .trim();
}

function normalizeSip(raw: string): NormalizedEndpointAddress | null {
  const withoutParameters = raw.split(";")[0] ?? raw;
  const match = SIP_URI_PATTERN.exec(withoutParameters);
  if (match === null) {
    return null;
  }
  const user = match[1];
  const host = match[2];
  if (user === undefined || host === undefined) {
    return null;
  }
  return { kind: "sip", address: `sip:${user.toLowerCase()}@${host.toLowerCase()}` };
}

function normalizePhone(raw: string): NormalizedEndpointAddress | null {
  const compact = raw.replace(PHONE_FORMATTING, "");
  if (!DIGITS_ONLY.test(compact)) {
    return null;
  }
  const withPlus = compact.startsWith("+") ? compact : `+${compact}`;
  if (!E164_PATTERN.test(withPlus)) {
    return null;
  }
  return { kind: "phone", address: withPlus };
}

/**
 * Returns the canonical address, or `null` when the value is neither a valid
 * E.164 number nor a `sip:` URI.
 */
export function normalizeEndpointAddress(
  raw: string,
): NormalizedEndpointAddress | null {
  const stripped = stripEnvelope(raw);
  if (stripped.length === 0) {
    return null;
  }
  return normalizeSip(stripped) ?? normalizePhone(stripped);
}
