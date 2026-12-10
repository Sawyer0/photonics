import type { TargetSpec } from "@swarm-voice/contracts";

const E164_PATTERN = /^\+[1-9]\d{1,14}$/;
const BROWSER_LINE_PATTERN =
  /(?:browser|sandbox|web)\s*(?:line)?\s*(\d{1,2})\b/iu;

export type SpokenPhoneResult =
  | { readonly kind: "E164"; readonly e164: string }
  | { readonly kind: "NEEDS_COUNTRY_CODE"; readonly digits: string }
  | { readonly kind: "UNREADABLE" };

/**
 * Maps phrases such as "browser line 2" to the `client:browser-line-2`
 * endpoint used by the sandbox WebRTC lines.
 */
export function mapBrowserLinePhrase(phrase: string): string | null {
  const match = BROWSER_LINE_PATTERN.exec(phrase);
  const index = match?.[1];
  if (index === undefined) {
    return null;
  }
  return `client:browser-line-${Number.parseInt(index, 10)}`;
}

/**
 * Normalizes a spoken phone number to E.164 without guessing a country.
 * Only numbers with an explicit international prefix are accepted; a bare
 * national number returns `NEEDS_COUNTRY_CODE` so the actor can ask.
 */
export function normalizeSpokenPhone(spoken: string): SpokenPhoneResult {
  const trimmed = spoken.trim();
  const compact = trimmed.replace(/[\s().-]/gu, "");
  if (E164_PATTERN.test(compact)) {
    return { kind: "E164", e164: compact };
  }
  const digits = compact.replace(/\D/gu, "");
  if (digits.length >= 7) {
    return { kind: "NEEDS_COUNTRY_CODE", digits };
  }
  return { kind: "UNREADABLE" };
}

export interface ResolvedVoiceTargets {
  readonly targets: readonly TargetSpec[];
  readonly needsCountryCodeFor: readonly string[];
}

/**
 * Resolves spoken targets into `TargetSpec`s. Browser-line phrases win over
 * phone parsing; unreadable or country-less numbers are returned for a
 * follow-up question instead of being guessed.
 */
export function resolveVoiceTargets(
  spokenTargets: readonly string[],
  defaultTargets: readonly TargetSpec[],
): ResolvedVoiceTargets {
  if (spokenTargets.length === 0) {
    return { targets: defaultTargets, needsCountryCodeFor: [] };
  }
  const targets: TargetSpec[] = [];
  const needsCountryCodeFor: string[] = [];
  spokenTargets.forEach((spoken, index) => {
    const browserLine = mapBrowserLinePhrase(spoken);
    if (browserLine !== null) {
      targets.push({
        id: `voice_${index + 1}`,
        name: browserLine,
        phone: browserLine,
      });
      return;
    }
    const phone = normalizeSpokenPhone(spoken);
    if (phone.kind === "E164") {
      targets.push({ id: `voice_${index + 1}`, name: phone.e164, phone: phone.e164 });
      return;
    }
    if (phone.kind === "NEEDS_COUNTRY_CODE") {
      needsCountryCodeFor.push(spoken);
    }
  });
  return { targets, needsCountryCodeFor };
}

export function parseDefaultVoiceTargets(
  raw: string | undefined,
): readonly TargetSpec[] {
  if (raw === undefined) {
    return [];
  }
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry, index) => ({
      id: `default_${index + 1}`,
      name: entry,
      phone: entry,
    }));
}

export function isValidVoiceTargetEndpoint(endpoint: string): boolean {
  return E164_PATTERN.test(endpoint) || /^client:browser-line-\d{1,2}$/u.test(endpoint);
}
