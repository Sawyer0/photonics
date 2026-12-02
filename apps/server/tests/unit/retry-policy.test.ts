import { describe, expect, it } from 'vitest';
import type { SleepFn } from '../../src/infra/retry-policy.js';
import { resolveRetryPolicyOptions } from '../../src/infra/retry-policy.js';

describe('resolveRetryPolicyOptions', () => {
  it('resolves shared retry defaults with an adapter timeout default', () => {
    expect(
      resolveRetryPolicyOptions({}, { timeoutMs: 15_000 }),
    ).toEqual({
      maxAttempts: 3,
      baseDelayMs: 200,
      maxDelayMs: 2_000,
      timeoutMs: 15_000,
    });
  });

  it('uses explicit overrides and omits optional hooks when they are absent', () => {
    const sleep: SleepFn = async () => {};
    const random = (): number => 0.25;
    const controller = new AbortController();
    const isRetryable = (): boolean => true;

    expect(
      resolveRetryPolicyOptions(
        {
          maxAttempts: 5,
          baseDelayMs: 50,
          maxDelayMs: 500,
          timeoutMs: 1_000,
          signal: controller.signal,
          sleep,
          random,
          isRetryable,
        },
        { timeoutMs: 15_000 },
      ),
    ).toEqual({
      maxAttempts: 5,
      baseDelayMs: 50,
      maxDelayMs: 500,
      timeoutMs: 1_000,
      signal: controller.signal,
      sleep,
      random,
      isRetryable,
    });

    const defaults = resolveRetryPolicyOptions({}, { timeoutMs: 10_000 });
    expect('signal' in defaults).toBe(false);
    expect('sleep' in defaults).toBe(false);
    expect('random' in defaults).toBe(false);
    expect('isRetryable' in defaults).toBe(false);
  });
});
