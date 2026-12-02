import { describe, expect, it } from 'vitest';
import {
  hashFactKeys,
  normalizeFactKeys,
} from '../../src/modules/hitl-escalator/fact-key-normalizer.js';

describe('fact-key-normalizer', () => {
  it('normalizes and hashes equivalent key sets identically', () => {
    expect(normalizeFactKeys([' VIN ', 'vin', 'Deposit_Approved'])).toEqual([
      'deposit_approved',
      'vin',
    ]);
    expect(hashFactKeys(['VIN', 'deposit_approved'])).toBe(
      hashFactKeys([' deposit_approved ', 'vin']),
    );
  });
});
