import { describe, expect, it } from 'vitest';
import { EventLogRepo } from '../../src/infra/db/repositories/event-log.repo.js';
import { IdempotencyRepo } from '../../src/infra/db/repositories/idempotency.repo.js';
import { DispatcherHandoff } from '../../src/modules/hitl-escalator/dispatcher-handoff.js';
import { createTestHarness } from '../harness/test-harness.js';

describe('Invariant 08: dispatcher handoff rings once and keeps its record', () => {
  it('never redirects twice and never drops the idempotency record', async () => {
    const harness = await createTestHarness();
    try {
      const blackboard = await harness.coordinator.createCampaign({
        campaign_id: 'cmp_inv_08',
        plugin_id: 'freight-swarm',
        goal: 'Handle a driver breakdown',
        fan_in_mode: 'FIRST_MATCH',
        commit_authority: 'AUTO_COMMIT',
        hard_constraints: [],
        ranking_rules: [],
        hitl_policy: { ring_timeout_ms: 14000, sms_fallback: true },
        targets: [{ id: 't1', name: 'Driver Mike', phone: '+15550002221' }],
        max_concurrency: 1,
      });
      const campaignId = blackboard.campaign_id;
      const targetCallId = `${campaignId}:t1`;
      const handoff = new DispatcherHandoff({
        clock: harness.clock,
        db: harness.db,
        idempotencyRepo: new IdempotencyRepo(),
        twilio: harness.twilio,
        coordinator: harness.coordinator,
        logger: harness.logger,
        mode: 'studio',
        accountSid: 'AC_test',
        studioFlowSid: 'FW_test',
      });
      const request = {
        campaignId,
        targetCallId,
        businessCallSid: 'CA_driver',
        blackboard,
        escalationReason: 'Driver reported breakdown',
      };

      const first = await handoff.attempt(request);
      expect(first.attempted).toBe(true);
      const second = await handoff.attempt(request);
      expect(second).toEqual({
        attempted: false,
        reason: 'ALREADY_ATTEMPTED',
        handoffId: first.attempted ? first.handoffId : '',
      });

      expect(harness.twilio.redirectedCalls).toHaveLength(1);
      const handoffId = first.attempted ? first.handoffId : '';
      const keys = await harness.db.query<{ idempotency_key: string }>(
        'SELECT idempotency_key FROM webhook_idempotency WHERE idempotency_key = $1',
        [`dispatcher_handoff:${handoffId}`],
      );
      expect(keys).toHaveLength(1);

      expect(
        await handoff.recordOutcome({
          handoffId,
          campaignId,
          targetCallId,
          dispatcherOutcome: 'TIMED_OUT',
        }),
      ).toBe(true);
      expect(
        await handoff.recordOutcome({
          handoffId,
          campaignId,
          targetCallId,
          dispatcherOutcome: 'TIMED_OUT',
        }),
      ).toBe(false);

      const third = await handoff.attempt(request);
      expect(third.attempted).toBe(false);
      expect(harness.twilio.redirectedCalls).toHaveLength(1);
      const keysAfterTimeout = await harness.db.query<{ idempotency_key: string }>(
        'SELECT idempotency_key FROM webhook_idempotency WHERE idempotency_key = $1',
        [`dispatcher_handoff:${handoffId}`],
      );
      expect(keysAfterTimeout).toHaveLength(1);

      const events = await new EventLogRepo().listByCampaign(harness.db, campaignId);
      expect(events.filter((event) => event.event_type === 'HANDOFF_ATTEMPTED')).toHaveLength(1);
      expect(events.filter((event) => event.event_type === 'HANDOFF_RESOLVED')).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });
});
