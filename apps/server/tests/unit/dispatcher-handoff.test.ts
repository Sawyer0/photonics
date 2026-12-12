import { describe, expect, it } from 'vitest';
import type {
  CallSnapshot,
  RedirectCallOptions,
} from '../../src/infra/twilio/twilio-gateway.js';
import { IdempotencyRepo } from '../../src/infra/db/repositories/idempotency.repo.js';
import { EventLogRepo } from '../../src/infra/db/repositories/event-log.repo.js';
import {
  DispatcherHandoff,
  type HandoffRequest,
} from '../../src/modules/hitl-escalator/dispatcher-handoff.js';
import { MockTwilioGateway } from '../harness/mock-twilio-gateway.js';
import { createTestHarness, type TestHarness } from '../harness/test-harness.js';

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

class UnreadableTwilioGateway extends FlakyTwilioGateway {
  public override async fetchCall(_callSid: string): Promise<CallSnapshot> {
    throw new Error('fetch blip');
  }
}

interface HandoffFixture {
  readonly harness: TestHarness;
  readonly handoff: DispatcherHandoff;
  readonly request: HandoffRequest;
  close(): Promise<void>;
}

async function createFixture(twilio: MockTwilioGateway): Promise<HandoffFixture> {
  const harness = await createTestHarness();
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
  const request: HandoffRequest = {
    campaignId: blackboard.campaign_id,
    targetCallId: `${blackboard.campaign_id}:t1`,
    businessCallSid: 'CA_driver',
    blackboard,
    escalationReason: 'Driver reported breakdown',
  };
  return { harness, handoff, request, close: () => harness.close() };
}

async function claimRows(
  fixture: HandoffFixture,
  handoffId: string,
): Promise<number> {
  const rows = await fixture.harness.db.query<{ idempotency_key: string }>(
    'SELECT idempotency_key FROM webhook_idempotency WHERE idempotency_key = $1',
    [`dispatcher_handoff:${handoffId}`],
  );
  return rows.length;
}

describe('DispatcherHandoff redirect failure', () => {
  it('releases the claim so a retry can reach the dispatcher', async () => {
    const twilio = new FlakyTwilioGateway();
    const fixture = await createFixture(twilio);
    try {
      // The provider shows no update since the attempt began: safe to release.
      twilio.callUpdatedAtMs = fixture.harness.clock.nowMs() - 1;

      const failed = await fixture.handoff.attempt(fixture.request);
      expect(failed.attempted).toBe(false);
      if (failed.attempted) {
        throw new Error('expected the redirect to fail');
      }
      expect(failed.reason).toBe('REDIRECT_FAILED');
      expect(twilio.redirectedCalls).toHaveLength(0);
      const handoffId = failed.handoffId ?? '';
      expect(await claimRows(fixture, handoffId)).toBe(0);

      const retried = await fixture.handoff.attempt(fixture.request);
      expect(retried).toEqual({ attempted: true, handoffId });
      expect(twilio.redirectedCalls).toHaveLength(1);
      expect(await claimRows(fixture, handoffId)).toBe(1);

      const events = await new EventLogRepo().listByCampaign(
        fixture.harness.db,
        fixture.request.campaignId,
      );
      const outcomes = events
        .filter((event) => event.event_type === 'HANDOFF_ATTEMPTED')
        .map((event) => JSON.parse(event.payload_json) as { outcome: string })
        .map((payload) => payload.outcome);
      expect(outcomes).toEqual(['FAILED', 'REDIRECTED']);
    } finally {
      await fixture.close();
    }
  });

  it('keeps the claim when the redirect may have landed', async () => {
    const twilio = new FlakyTwilioGateway();
    const fixture = await createFixture(twilio);
    try {
      // The call was updated after the attempt began: the redirect may have
      // landed, so a retry must not ring the dispatcher again.
      twilio.callUpdatedAtMs = fixture.harness.clock.nowMs() + 1_000;

      const failed = await fixture.handoff.attempt(fixture.request);
      expect(failed.attempted).toBe(false);
      if (failed.attempted) {
        throw new Error('expected the redirect to fail');
      }
      const handoffId = failed.handoffId ?? '';
      expect(await claimRows(fixture, handoffId)).toBe(1);

      const retried = await fixture.handoff.attempt(fixture.request);
      expect(retried).toMatchObject({
        attempted: false,
        reason: 'ALREADY_ATTEMPTED',
      });
      expect(twilio.redirectedCalls).toHaveLength(0);
    } finally {
      await fixture.close();
    }
  });

  it('keeps the claim when the provider cannot be read', async () => {
    const twilio = new UnreadableTwilioGateway();
    const fixture = await createFixture(twilio);
    try {
      const failed = await fixture.handoff.attempt(fixture.request);
      expect(failed.attempted).toBe(false);
      if (failed.attempted) {
        throw new Error('expected the redirect to fail');
      }
      const handoffId = failed.handoffId ?? '';
      expect(await claimRows(fixture, handoffId)).toBe(1);

      const retried = await fixture.handoff.attempt(fixture.request);
      expect(retried).toMatchObject({
        attempted: false,
        reason: 'ALREADY_ATTEMPTED',
      });
      expect(twilio.redirectedCalls).toHaveLength(0);
    } finally {
      await fixture.close();
    }
  });
});
