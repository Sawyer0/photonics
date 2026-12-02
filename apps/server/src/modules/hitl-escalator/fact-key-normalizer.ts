import { createHash } from 'node:crypto';

/**
 * Normalizes fact keys by trimming whitespace, lowercasing, deduplicating,
 * and sorting lexicographically so equivalent key sets hash identically.
 */
export function normalizeFactKeys(keys: readonly string[]): string[] {
  const normalized = new Set<string>();
  for (const key of keys) {
    const trimmed = key.trim().toLowerCase();
    if (trimmed.length > 0) {
      normalized.add(trimmed);
    }
  }
  return Array.from(normalized).sort();
}

/**
 * Computes a deterministic SHA-256 hex digest for a set of fact keys.
 */
export function hashFactKeys(keys: readonly string[]): string {
  const normalized = normalizeFactKeys(keys);
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}
