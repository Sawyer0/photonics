import { describe, expect, it } from 'vitest';
import type { CampaignSpec } from '@swarm-voice/contracts';
import { CallCheckpointSchema } from '@swarm-voice/contracts';
import { CheckpointRepo } from '../../src/infra/db/repositories/checkpoint.repo.js';
import { CampaignRepo } from '../../src/infra/db/repositories/campaign.repo.js';
import { HitlRepo } from '../../src/infra/db/repositories/hitl.repo.js';
import { HitlDialRepo } from '../../src/infra/db/repositories/hitl-dial.repo.js';
import { RoutingRepo } from '../../src/infra/db/repositories/routing.repo.js';
import { UserEndpointRepo } from '../../src/infra/db/repositories/user-endpoint.repo.js';
import { TimerRepo } from '../../src/infra/db/repositories/timer.repo.js';
import { campaignPinDigest } from '../../src/infra/security/campaign-pin.js';
import { CallbackRecovery } from '../../src/modules/channel-router/callback-recovery.js';
import { HitlEscalatorService } from '../../src/modules/hitl-escalator/hitl-escalator.service.js';
import { InboundTriageService } from '../../src/modules/inbound-triage/inbound-triage.service.js';
import { createTestHarness, type TestHarness } from '../harness/test-harness.js';

const TWILIO_NUMBER = '+15550001111';
const OWNER_NUMBER = '+15559990000';
const PIN = '1234';

function makeSpec(campaignId: string): CampaignSpec {
  return {
    campaign_id: campaignId,
    plugin_id: 'quote-swarm',
    goal: 'Collect a brake quote',
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: {
      ring_timeout_ms: 14_000,sms_fallback: false,
    },
    targets: [{ id: 't1', name: 'Bay Auto', phone: '+14155550101' }],
    max_concurrency: 1,
    fan_in_mode: 'COLLECT_AND_RANK',
    commit_authority: 'AUTO_COMMIT',
    twilio_from_number: TWILIO_NUMBER,
  };
}

async function seedCampaign(
  harness: TestHarness,
  campaignId: string,
): Promise<void> {
  await harness.coordinator.createCampaign(
    makeSpec(campaignId),
    undefined,
    undefined,
    campaignPinDigest(campaignId, PIN),
  );
  await harness.db.transaction((tx) =>
    new RoutingRepo().upsertRoute(tx, {
      twilio_number: TWILIO_NUMBER,
      remote_endpoint: OWNER_NUMBER,
      route_role: 'USER_HITL',
      route_kind: 'voice',
      campaign_id: campaignId,
      target_call_id: `${campaignId}:t1`,
      expires_at: '2027-01-01T00:00:00.000Z',
      created_at: '2026-12-02T11:00:00.000Z',
    }),
  );
}

function makeService(
  harness: TestHarness,
  callerNumber: string,
): InboundTriageService {
  const hitlEscalator = new HitlEscalatorService({
    clock: harness.clock,
    db: harness.db,
    hitlRepo: new HitlRepo(),
    hitlDialRepo: new HitlDialRepo(),
    timerRepo: new TimerRepo(),
    twilio: harness.twilio,
    coordinator: harness.coordinator,
    logger: harness.logger,
    fromNumber: TWILIO_NUMBER,
    twimlBaseUrl: 'https://example.test',
    statusCallbackUrl: 'https://example.test/v1/webhooks/twilio/status',
    ringTimeoutSec: 14,
  });
  return new InboundTriageService({
    db: harness.db,
    clock: harness.clock,
    callerNumber,
    twilioNumber: TWILIO_NUMBER,
    routingRepo: new RoutingRepo(),
      userEndpointRepo: new UserEndpointRepo(),
    campaignRepo: new CampaignRepo(),
    hitlRepo: new HitlRepo(),
    callbackRecovery: new CallbackRecovery({
      db: harness.db,
      clock: harness.clock,
      campaignRepo: new CampaignRepo(),
      checkpointRepo: new CheckpointRepo(),
      routingRepo: new RoutingRepo(),
    }),
    coordinator: harness.coordinator,
    hitlEscalator,
  });
}

describe('Inbound caller-ID spoof protection', () => {
  it('requires the PIN before disclosing status and authorizes only the matching campaign', async () => {
    const harness = await createTestHarness();
    try {
      await seedCampaign(harness, 'cmp_pin');
      const service = makeService(harness, OWNER_NUMBER);

      expect(await service.getAuthorizedSwarmStatus()).toBeNull();

      const verified = await service.verifyCampaignPin(PIN);
      expect(verified).toEqual({ verified: true, locked: false });
      const status = await service.getAuthorizedSwarmStatus();
      expect(status?.campaignId).toBe('cmp_pin');
      expect(status?.status).toBe('ACTIVE');
    } finally {
      await harness.close();
    }
  });

  it('ignores a spoofed caller number even with the correct PIN', async () => {
    const harness = await createTestHarness();
    try {
      await seedCampaign(harness, 'cmp_pin');
      const service = makeService(harness, '+15558887777');
      const result = await service.verifyCampaignPin(PIN);
      expect(result.verified).toBe(false);
      expect(await service.getAuthorizedSwarmStatus()).toBeNull();
    } finally {
      await harness.close();
    }
  });

  it('locks phone verification after three wrong PINs without confirming the campaign', async () => {
    const harness = await createTestHarness();
    try {
      await seedCampaign(harness, 'cmp_pin');
      const service = makeService(harness, OWNER_NUMBER);
      await service.verifyCampaignPin('0000');
      await service.verifyCampaignPin('0000');
      const third = await service.verifyCampaignPin('0000');
      expect(third).toEqual({ verified: false, locked: true });
      const afterLock = await service.verifyCampaignPin(PIN);
      expect(afterLock.verified).toBe(false);
      expect(await service.getAuthorizedSwarmStatus()).toBeNull();
    } finally {
      await harness.close();
    }
  });

  it('refuses to resolve HITL facts without a verified PIN', async () => {
    const harness = await createTestHarness();
    try {
      await seedCampaign(harness, 'cmp_pin');
      const service = makeService(harness, OWNER_NUMBER);
      const result = await service.resolveHitlVoice(
        { preferred_time: 'Tuesday' },
        'Caller answered',
      );
      expect(result).toEqual({
        resolved: false,
        reason: 'Campaign PIN required',
      });
      const checkpoint = await harness.db.transaction(async (tx) => {
        const row = await new CheckpointRepo().findById(tx, 'cmp_pin:t1');
        return row === null
          ? null
          : CallCheckpointSchema.parse(JSON.parse(row.checkpoint_json));
      });
      expect(checkpoint?.facts).toEqual({});
    } finally {
      await harness.close();
    }
  });
});
