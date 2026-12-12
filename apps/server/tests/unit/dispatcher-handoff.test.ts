import { describe, expect, it } from 'vitest';
import type { RedirectCallOptions } from '../../src/infra/twilio/twilio-gateway.js';
import { IdempotencyRepo } from '../../src/infra/db/repositories/idempotency.repo.js';
import { EventLogRepo } from '../../src/infra/db/repositories/event-log.repo.js';
import { DispatcherHandoff } from '../../src/modules/hitl-escalator/dispatcher-handoff.js';
import { MockTwilioGateway } from '../harness/mock-twilio-gateway.js';
import { createTestHarness } from '../harness/test-harness.js';

class FlakyTwilioGateway extends MockTwilioGateway {
  public failRedirects = 1;

  public override async redirectCall(options: RedirectCallOptions): Promise<void> {
    if (this.failRedirects > 0) {
      this.failRedirects -= 1;
      throw new Error('twilio blip');
    }
    return super.redirectCall(options);
  }
}

describe('DispatcherHandoff redirect failure', () => {
  it('releases the claim so a retry can reach the dispatcher', async () => {
    const harness = await createTestHarness();
    try {
      const blackboard = await harness.coordinator.createCampaign({
        campaign_id: 'cmp_redirect_retry',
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
      const twilio = new FlakyTwilioGateway();
      const handoff = new DispatcherHandoff({
        clock: harness.clock,
        db: harness.db,
        idempotencyRepo: new IdempotencyRepo(),
        twilio,
        coordinator: harness.coordinator,
        logger: harness.logger,
        mode: 'studio',
        accountSid: 'AC_test',
        studioFlowSid: 'FW_test',
      });
      const request = {
        campaignId: blackboard.campaign_id,
        targetCallId: `${blackboard.campaign_id}:t1`,
        businessCallSid: 'CA_driver',
        blackboard,
        escalationReason: 'Driver reported breakdown',
      };

      const failed = await handoff.attempt(request);
      expect(failed.attempted).toBe(false);
      if (failed.attempted) {
        throw new Error('expected the redirect to fail');
      }
      expect(failed.reason).toBe('REDIRECT_FAILED');
      expect(twilio.redirectedCalls).toHaveLength(0);
      const handoffId = failed.handoffId ?? '';
      const releasedRows = await harness.db.query<{ idempotency_key: string }>(
        'SELECT idempotency_key FROM webhook_idempotency WHERE idempotency_key = $1',
        [`dispatcher_handoff:${handoffId}`],
      );
      expect(releasedRows).toHaveLength(0);

      const retried = await handoff.attempt(request);
      expect(retried).toEqual({ attempted: true, handoffId });
      expect(twilio.redirectedCalls).toHaveLength(1);
      const claimedRows = await harness.db.query<{ idempotency_key: string }>(
        'SELECT idempotency_key FROM webhook_idempotency WHERE idempotency_key = $1',
        [`dispatcher_handoff:${handoffId}`],
      );
      expect(claimedRows).toHaveLength(1);

      const events = await new EventLogRepo().listByCampaign(
        harness.db,
        blackboard.campaign_id,
      );
      const outcomes = events
        .filter((event) => event.event_type === 'HANDOFF_ATTEMPTED')
        .map((event) => JSON.parse(event.payload_json) as { outcome: string })
        .map((payload) => payload.outcome);
      expect(outcomes).toEqual(['FAILED', 'REDIRECTED']);
    } finally {
      await harness.close();
    }
  });
});
