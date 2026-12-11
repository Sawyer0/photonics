/**
 * Picks one caller ID per campaign from a configured pool. Sticky (not
 * rotating) so callbacks always see the same number for a campaign; number
 * cycling hurts answer rates and looks like spam.
 */
export function selectStickyCallerId(
  pool: readonly string[],
  campaignId: string,
): string | undefined {
  if (pool.length === 0) {
    return undefined;
  }
  let hash = 0;
  for (const character of campaignId) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return pool[hash % pool.length];
}
