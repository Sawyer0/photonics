export type OpenerCategory =
  | 'IVR'
  | 'VOICEMAIL'
  | 'GATEKEEPER'
  | 'DECISION_MAKER'
  | 'WRONG_NUMBER';

const VOICEMAIL_PATTERNS: readonly RegExp[] = [
  /\bvoicemail\b/i,
  /\bleave a message\b/i,
  /\brecord your message\b/i,
  /\b(?:after|at) the (?:beep|tone)\b/i,
  /\bnot available\b/i,
  /\bmailbox\b.*\b(?:full|not set up|cannot accept)\b/i,
];

const IVR_PATTERNS: readonly RegExp[] = [
  /\bpress \d\b/i,
  /\bfor .+ press\b/i,
  /\bpara espa[nñ]ol\b/i,
  /\bmain menu\b/i,
  /\bautomated (system|menu)\b/i,
];

const WRONG_NUMBER_PATTERNS: readonly RegExp[] = [
  /\bwrong number\b/i,
  /\bno one here by that name\b/i,
  /\byou have the wrong\b/i,
];

const GATEKEEPER_PATTERNS: readonly RegExp[] = [
  /\breception(ist)?\b/i,
  /\bfront desk\b/i,
  /\btransfer you\b/i,
  /\bput you through\b/i,
  /\bmay i ask who('s| is) calling\b/i,
];

export function classifyOpener(utterance: string): OpenerCategory {
  const normalized = utterance.trim();
  if (normalized.length === 0) {
    return 'DECISION_MAKER';
  }
  for (const pattern of VOICEMAIL_PATTERNS) {
    if (pattern.test(normalized)) {
      return 'VOICEMAIL';
    }
  }
  for (const pattern of IVR_PATTERNS) {
    if (pattern.test(normalized)) {
      return 'IVR';
    }
  }
  for (const pattern of WRONG_NUMBER_PATTERNS) {
    if (pattern.test(normalized)) {
      return 'WRONG_NUMBER';
    }
  }
  for (const pattern of GATEKEEPER_PATTERNS) {
    if (pattern.test(normalized)) {
      return 'GATEKEEPER';
    }
  }
  return 'DECISION_MAKER';
}
