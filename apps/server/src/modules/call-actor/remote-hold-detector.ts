/**
 * Recognizes conversational boilerplate that indicates the counterparty placed
 * the call into a remote hold queue. Recognition is intentionally narrow: only
 * well-known hold phrasing returns true, so ordinary speech always resumes the
 * conversation.
 */
const REMOTE_HOLD_PHRASES: readonly string[] = [
  'your call is important to us',
  'your call is important',
  'please continue to hold',
  'please hold',
  'all representatives are currently assisting',
  'all of our representatives are currently assisting',
  'thank you for holding',
  'thanks for holding',
  'stay on the line',
  'remain on the line',
  'one moment please',
  'hold on',
];

export function isRemoteHoldPhrase(utterance: string): boolean {
  const normalized = utterance.trim().toLowerCase();
  if (normalized.length === 0) {
    return false;
  }
  if (/\bpress \d\b/i.test(normalized)) {
    return false;
  }
  return REMOTE_HOLD_PHRASES.some((phrase) => normalized.includes(phrase));
}
