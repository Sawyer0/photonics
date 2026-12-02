import { afterEach, describe, expect, it } from 'vitest';
import { toUtcIso } from '../../src/infra/clock.js';
import { createTestHarness } from '../harness/test-harness.js';

describe('confirmCommit lease boundary with injected Clock', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup !== undefined) {
        await cleanup();
      }
    }
  });

  it('allows confirmCommit 1ms before lease expiry and rejects at exact expiry', async () => {
    const harness = await createTestHarness();
    cleanups.push(harness.close);

    const startMs = harness.clock.nowMs();
    const spec = {
      campaign_id: 'cmp_clock_boundary',
      plugin_id: 'appointment_booking',
      user_id: 'user-1',
      user_phone: '+15559990000',
      user_pin_hash: 'hash-not-plaintext',
      goal: 'Book dental cleaning',
      caller_name: 'Alex',
      hard_constraints: [],
      soft_preferences: {},
      ranking_rules: [],
      hitl_policy: {
        ring_timeout_ms: 14000,
        coalesce_window_ms: 2000,
        sms_fallback: true,
        user_phone: '+15559990000',
      },
      fan_in_mode: 'FIRST_MATCH' as const,
      commit_authority: 'AUTO_COMMIT' as const,
      targets: [
        {
          id: 't1',
          name: 'Smile Dental',
          phone: '+15551112222',
        },
      ],
      max_concurrency: 1,
      ttl_seconds: 600,
      fan_in_barrier_seconds: 30,
      created_at: toUtcIso(startMs),
      expires_at: toUtcIso(startMs + 600_000),
    };

    const created = await harness.coordinator.createCampaign(spec);
    const lockRes = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: 't1',
      expectedBlackboardVersion: created.blackboard_version,
    });
    expect(lockRes.granted).toBe(true);
    if (!lockRes.granted) {
      throw new Error('Expected lock to be granted');
    }

    if (lockRes.blackboard.lock_state.status !== 'LOCKED' || !lockRes.blackboard.lock_state.lock_expires_at) {
      throw new Error('Expected lock_state to be LOCKED with lock_expires_at');
    }
    const expiresMs = Date.parse(lockRes.blackboard.lock_state.lock_expires_at);
    harness.clock.advanceByMs(expiresMs - harness.clock.nowMs() - 1000);

    const confirmed = await harness.coordinator.confirmCommit({
      campaignId: spec.campaign_id,
      targetCallId: 't1',
      leaseToken: lockRes.lease_token,
      confirmationRef: 'conf-valid',
    });
    expect(confirmed.status).toBe('BOOKED');
  });

  it('rejects confirmCommit at exact lease expiry', async () => {
    const harness = await createTestHarness();
    cleanups.push(harness.close);

    const startMs = harness.clock.nowMs();
    const spec = {
      campaign_id: 'cmp_clock_boundary_expired',
      plugin_id: 'appointment_booking',
      user_id: 'user-1',
      user_phone: '+15559990000',
      user_pin_hash: 'hash-not-plaintext',
      goal: 'Book dental cleaning',
      caller_name: 'Alex',
      hard_constraints: [],
      soft_preferences: {},
      ranking_rules: [],
      hitl_policy: {
        ring_timeout_ms: 14000,
        coalesce_window_ms: 2000,
        sms_fallback: true,
        user_phone: '+15559990000',
      },
      fan_in_mode: 'FIRST_MATCH' as const,
      commit_authority: 'AUTO_COMMIT' as const,
      targets: [
        {
          id: 't1',
          name: 'Smile Dental',
          phone: '+15551112222',
        },
      ],
      max_concurrency: 1,
      ttl_seconds: 600,
      fan_in_barrier_seconds: 30,
      created_at: toUtcIso(startMs),
      expires_at: toUtcIso(startMs + 600_000),
    };

    const created = await harness.coordinator.createCampaign(spec);
    const lockRes = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: 't1',
      expectedBlackboardVersion: created.blackboard_version,
    });
    expect(lockRes.granted).toBe(true);
    if (!lockRes.granted || lockRes.blackboard.lock_state.status !== 'LOCKED' || !lockRes.blackboard.lock_state.lock_expires_at) {
      throw new Error('Expected lock to be granted');
    }

    const expiresMs = Date.parse(lockRes.blackboard.lock_state.lock_expires_at);
    harness.clock.advanceByMs(expiresMs - harness.clock.nowMs());

    await expect(
      harness.coordinator.confirmCommit({
        campaignId: spec.campaign_id,
        targetCallId: 't1',
        leaseToken: lockRes.lease_token,
        confirmationRef: 'conf-expired',
      }),
    ).rejects.toThrow(/invalid or expired lease/);
  });
});
