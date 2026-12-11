import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { FakeClock, toUtcIso } from '../../src/infra/clock.js';
import { TimerRepo } from '../../src/infra/db/repositories/timer.repo.js';
import {
  createPostgresHarness,
  describePostgres,
  makeCampaignSpec,
} from '../harness/postgres-coordination-harness.js';

const NOW = '2026-12-11T12:00:00.000Z';

describePostgres('durable coordination on PostgreSQL', () => {
  const harness = createPostgresHarness();
  afterEach(harness.cleanup);

  it('orders a lock across two instances and survives an instance restart', async () => {
    const dbA = await harness.connect();
    const dbB = await harness.connect();
    const clock = new FakeClock(NOW);
    const instanceA = harness.runtimeFor(dbA, clock);
    const instanceB = harness.runtimeFor(dbB, clock);
    const campaignId = `cmp_pg_${randomUUID().replaceAll('-', '')}`;
    const spec = makeCampaignSpec(campaignId);

    const created = await instanceA.createCampaign(spec);
    const observedByB = await instanceB.getBlackboard(campaignId);
    expect(observedByB.blackboard_version).toBe(created.blackboard_version);

    // Each command drain holds the campaign worker lease for 30s; advance
    // the clock so the next instance can claim the following command.
    clock.advanceByMs(31_000);
    const lockA = await instanceA.requestCommitLock({
      campaignId,
      targetCallId: `${campaignId}:t1`,
      expectedBlackboardVersion: created.blackboard_version,
    });
    expect(lockA.granted).toBe(true);

    clock.advanceByMs(31_000);
    const lockB = await instanceB.requestCommitLock({
      campaignId,
      targetCallId: `${campaignId}:t2`,
      expectedBlackboardVersion: created.blackboard_version,
    });
    expect(lockB.granted).toBe(false);

    // Simulate a process restart of instance B against the same database.
    clock.advanceByMs(31_000);
    const dbC = await harness.connect();
    const instanceC = harness.runtimeFor(dbC, clock);
    const replayed = await instanceC.replayCampaign(campaignId);
    expect(replayed.lock_state.status).toBe('LOCKED');
    expect(replayed.lock_state.holder_call_id).toBe(`${campaignId}:t1`);

    const leaseToken =
      lockA.blackboard.lock_state.status === 'LOCKED'
        ? lockA.blackboard.lock_state.lease_token
        : undefined;
    expect(leaseToken).toBeDefined();
    const confirmed = await instanceC.confirmCommit({
      campaignId,
      targetCallId: `${campaignId}:t1`,
      leaseToken: leaseToken ?? '',
    });
    expect(confirmed.status).toBe('BOOKED');
    expect((await instanceA.getBlackboard(campaignId)).status).toBe('BOOKED');
  });

  it('fences timer claims between two instances', async () => {
    const dbA = await harness.connect();
    const dbB = await harness.connect();
    const clock = new FakeClock(NOW);
    const timerRepo = new TimerRepo();
    const campaignId = `cmp_pg_timer_${randomUUID().replaceAll('-', '')}`;
    const timerId = `timer_${randomUUID()}`;
    const nowIso = clock.now().toISOString();
    const claimExpiresAt = toUtcIso(clock.nowMs() + 30_000);
    await harness.runtimeFor(dbA, clock).createCampaign(makeCampaignSpec(campaignId));
    await dbA.execRaw('DELETE FROM scheduled_timers');

    await dbA.transaction((tx) =>
      timerRepo.schedule(tx, {
        timer_id: timerId,
        campaign_id: campaignId,
        target_call_id: null,
        timer_type: 'TEST_TIMER',
        payload_json: '{}',
        fire_at: nowIso,
        status: 'PENDING',
        claimed_at: null,
        created_at: nowIso,
      }),
    );

    const claimedByA = await timerRepo.claimDueTimers(dbA, nowIso, claimExpiresAt);
    expect(claimedByA).toHaveLength(1);
    const claimToken = claimedByA[0]?.claim_token ?? '';
    expect(claimToken.length).toBeGreaterThan(0);

    const claimedByB = await timerRepo.claimDueTimers(dbB, nowIso, claimExpiresAt);
    expect(claimedByB).toHaveLength(0);

    expect(
      await dbB.transaction((tx) => timerRepo.markFired(tx, timerId, 'stale-token')),
    ).toBe(false);
    expect(
      await dbA.transaction((tx) => timerRepo.markFired(tx, timerId, claimToken)),
    ).toBe(true);
  });
});
