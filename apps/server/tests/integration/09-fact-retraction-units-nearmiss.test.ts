import { describe, expect, it } from 'vitest';
import type {
  CampaignSpec,
  CoordinatorEvent,
  ExtractField,
  HardConstraint,
  RankingRule,
} from '@swarm-voice/contracts';
import { CheckpointRepo } from '../../src/infra/db/repositories/checkpoint.repo.js';
import { IdempotencyRepo } from '../../src/infra/db/repositories/idempotency.repo.js';
import { RoutingRepo } from '../../src/infra/db/repositories/routing.repo.js';
import { campaignPinDigest } from '../../src/infra/security/campaign-pin.js';
import { InboundRouter } from '../../src/modules/channel-router/inbound-router.js';
import { SmsFactParser } from '../../src/modules/channel-router/sms-fact-parser.js';
import { WebhookIngestor } from '../../src/modules/channel-router/webhook-ingestor.js';
import { createTestHarness, type TestHarness } from '../harness/test-harness.js';
import { setupServer, TEST_API_KEY } from '../harness/http-api-test-harness.js';

function makeSpec(params: {
  readonly campaignId: string;
  readonly constraints?: readonly HardConstraint[];
  readonly rankings?: readonly RankingRule[];
  readonly extractFields?: readonly ExtractField[];
  readonly targets?: readonly { id: string; name: string; phone: string }[];
}): CampaignSpec {
  return {
    campaign_id: params.campaignId,
    plugin_id: 'quote-swarm',
    goal: 'Collect quotes',
    hard_constraints: [...(params.constraints ?? [])],
    ranking_rules: [...(params.rankings ?? [])],
    extract_fields: [...(params.extractFields ?? [])],
    hitl_policy: {
      ring_timeout_ms: 14_000,
      coalesce_window_ms: 2_000,
      sms_fallback: false,
      user_phone: '+15559990000',
    },
    targets: [...(params.targets ?? [
      { id: 't1', name: 'Alpha', phone: '+14155550101' },
    ])],
    max_concurrency: 2,
    fan_in_mode: 'COLLECT_AND_RANK',
    commit_authority: 'AUTO_COMMIT',
  };
}

const PRICE_FIELD: ExtractField = {
  key: 'price',
  required: true,
  value_format: 'currency_usd',
};
const PRICE_LIMIT: HardConstraint = {
  field: 'price',
  operator: 'lte',
  value: 300,
};
const PRICE_ASC: RankingRule = {
  field: 'price',
  direction: 'asc',
  weight: 1,
};

async function markOfferExtracted(
  harness: TestHarness,
  callId: string,
): Promise<void> {
  const repo = new CheckpointRepo();
  await harness.db.transaction(async (tx) => {
    const row = await repo.findById(tx, callId);
    if (row === null) {
      throw new Error(`missing checkpoint ${callId}`);
    }
    const checkpoint = JSON.parse(row.checkpoint_json) as Record<string, unknown>;
    checkpoint['status'] = 'OFFER_EXTRACTED';
    await repo.upsert(tx, {
      ...row,
      status: 'OFFER_EXTRACTED',
      checkpoint_json: JSON.stringify(checkpoint),
    });
  });
}

describe('Integration: fact normalization, retraction, and near misses', () => {
  it('normalizes currency, time, and duration values deterministically', async () => {
    const harness = await createTestHarness();
    try {
      const campaignId = 'cmp_norm';
      await harness.coordinator.createCampaign(makeSpec({
        campaignId,
        constraints: [PRICE_LIMIT],
        rankings: [PRICE_ASC],
        extractFields: [
          PRICE_FIELD,
          { key: 'close_time', required: true, value_format: 'time_24h' },
          { key: 'duration', required: true, value_format: 'duration_min' },
        ],
      }));
      const blackboard = await harness.coordinator.reportFact({
        campaignId,
        targetCallId: `${campaignId}:t1`,
        facts: { price: '240 flat', close_time: '2:30PM', duration: '90mins' },
      });
      expect(blackboard.best_candidate?.facts).toMatchObject({
        price: 240,
        close_time: 150,
        duration: 90,
      });
    } finally {
      await harness.close();
    }
  });

  it('flags ambiguous rate values as caveats and keeps them unresolved', async () => {
    const harness = await createTestHarness();
    try {
      const campaignId = 'cmp_ambig';
      await harness.coordinator.createCampaign(makeSpec({
        campaignId,
        constraints: [PRICE_LIMIT],
        extractFields: [PRICE_FIELD],
      }));
      const blackboard = await harness.coordinator.reportFact({
        campaignId,
        targetCallId: `${campaignId}:t1`,
        facts: { price: '$120/hr' },
        caveats: ['price may be a rate'],
      });
      const checkpoint = await harness.coordinator.getCallCheckpoint(
        `${campaignId}:t1`,
      );
      expect(blackboard.best_candidate).toBeNull();
      expect(checkpoint?.facts['price']).toBe('$120/hr');
      expect(checkpoint?.caveats.join(' ')).toContain('rate');
    } finally {
      await harness.close();
    }
  });

  it('keeps empty constraints and rankings deterministic and finite', async () => {
    const harness = await createTestHarness();
    try {
      const campaignId = 'cmp_empty';
      await harness.coordinator.createCampaign(makeSpec({
        campaignId,
        targets: [
          { id: 't1', name: 'Alpha', phone: '+14155550101' },
          { id: 't2', name: 'Beta', phone: '+14155550102' },
        ],
      }));
      const first = await harness.coordinator.reportFact({
        campaignId,
        targetCallId: `${campaignId}:t1`,
        facts: { answer: 'alpha' },
      });
      expect(first.best_candidate?.score).toBe(0);
      harness.clock.advanceByMs(1_000);
      const second = await harness.coordinator.reportFact({
        campaignId,
        targetCallId: `${campaignId}:t2`,
        facts: { answer: 'beta' },
      });
      expect(second.best_candidate?.target_call_id).toBe(`${campaignId}:t1`);
      expect(Number.isFinite(second.best_candidate?.score ?? NaN)).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it('retracts null facts, recomputes all candidates, and replays the change', async () => {
    const harness = await createTestHarness();
    try {
      const campaignId = 'cmp_retract';
      await harness.coordinator.createCampaign(makeSpec({
        campaignId,
        constraints: [PRICE_LIMIT],
        rankings: [PRICE_ASC],
        extractFields: [PRICE_FIELD],
        targets: [
          { id: 't1', name: 'Alpha', phone: '+14155550101' },
          { id: 't2', name: 'Beta', phone: '+14155550102' },
        ],
      }));
      const t1 = `${campaignId}:t1`;
      const t2 = `${campaignId}:t2`;
      await harness.coordinator.reportFact({
        campaignId, targetCallId: t1, facts: { price: 200 },
      });
      await harness.coordinator.reportFact({
        campaignId, targetCallId: t2, facts: { price: 250 },
      });
      const retracted = await harness.coordinator.reportFact({
        campaignId, targetCallId: t1, facts: { price: null },
      });
      expect(retracted.best_candidate?.target_call_id).toBe(t2);

      const events = await harness.coordinator.listCampaignEvents(campaignId);
      const retraction = events.find(
        (event: CoordinatorEvent) =>
          event.type === 'FACT_CHANGED' &&
          event.target_call_id === t1 &&
          event.fact_key === 'price' &&
          event.fact_value === null,
      );
      expect(retraction).toBeDefined();

      const replayed = await harness.coordinator.replayCampaign(campaignId);
      expect(replayed.calls.get(t1)?.facts['price']).toBeUndefined();
      expect(replayed.best_candidate?.target_call_id).toBe(t2);
    } finally {
      await harness.close();
    }
  });

  it('reconsiders OFFER_EXTRACTED checkpoints after a fact change', async () => {
    const harness = await createTestHarness();
    try {
      const campaignId = 'cmp_offer';
      await harness.coordinator.createCampaign(makeSpec({
        campaignId,
        constraints: [PRICE_LIMIT],
        rankings: [PRICE_ASC],
        extractFields: [PRICE_FIELD],
        targets: [
          { id: 't1', name: 'Alpha', phone: '+14155550101' },
          { id: 't2', name: 'Beta', phone: '+14155550102' },
        ],
      }));
      const t1 = `${campaignId}:t1`;
      const t2 = `${campaignId}:t2`;
      await harness.coordinator.reportFact({
        campaignId, targetCallId: t2, facts: { price: 250 },
      });
      await markOfferExtracted(harness, t2);
      await harness.coordinator.reportFact({
        campaignId, targetCallId: t1, facts: { price: 200 },
      });
      const blackboard = await harness.coordinator.reportFact({
        campaignId, targetCallId: t1, facts: { price: null },
      });
      expect(blackboard.best_candidate?.target_call_id).toBe(t2);
      const checkpoint = await harness.coordinator.getCallCheckpoint(t2);
      expect(checkpoint?.status).toBe('OFFER_EXTRACTED');
    } finally {
      await harness.close();
    }
  });

  it('ranks near misses, persists them, and approves a single constraint', async () => {
    const harness = await createTestHarness();
    try {
      const campaignId = 'cmp_near';
      await harness.coordinator.createCampaign(makeSpec({
        campaignId,
        constraints: [PRICE_LIMIT],
        extractFields: [PRICE_FIELD],
        targets: [
          { id: 't1', name: 'Alpha', phone: '+14155550101' },
          { id: 't2', name: 'Beta', phone: '+14155550102' },
        ],
      }));
      await harness.coordinator.reportFact({
        campaignId, targetCallId: `${campaignId}:t1`, facts: { price: 400 },
      });
      await harness.coordinator.reportFact({
        campaignId, targetCallId: `${campaignId}:t2`, facts: { price: 350 },
      });
      const afterBarrier = await harness.coordinator.handleFanInBarrier(
        campaignId,
      );
      expect(afterBarrier.status).toBe('ACTIVE');
      const nearMisses = await harness.coordinator.listNearMisses(campaignId);
      expect(nearMisses.map((entry) => entry.target_call_id)).toEqual([
        `${campaignId}:t2`,
        `${campaignId}:t1`,
      ]);

      const approved = await harness.coordinator.approveNearMiss(
        campaignId,
        `${campaignId}:t2`,
        'price',
      );
      expect(approved.best_candidate?.target_call_id).toBe(`${campaignId}:t2`);
      const events = await harness.coordinator.listCampaignEvents(campaignId);
      expect(
        events.some(
          (event) =>
            event.type === 'CALLBACK_SCHEDULED' &&
            event.reason === 'RELAX_CONSTRAINT_APPROVED',
        ),
      ).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it('rejects near-miss approval for multi-constraint, terminal, and read-only campaigns', async () => {
    const harness = await createTestHarness();
    try {
      const campaignId = 'cmp_near_reject';
      await harness.coordinator.createCampaign(makeSpec({
        campaignId,
        constraints: [
          PRICE_LIMIT,
          { field: 'close_time', operator: 'before', value: '17:00' },
        ],
        extractFields: [
          PRICE_FIELD,
          { key: 'close_time', required: true, value_format: 'time_24h' },
        ],
      }));
      await harness.coordinator.reportFact({
        campaignId,
        targetCallId: `${campaignId}:t1`,
        facts: { price: 400, close_time: '18:30' },
      });
      await harness.coordinator.handleFanInBarrier(campaignId);
      const nearMisses = await harness.coordinator.listNearMisses(campaignId);
      expect(nearMisses[0]?.failed_constraint_count).toBe(2);
      await expect(
        harness.coordinator.approveNearMiss(
          campaignId,
          `${campaignId}:t1`,
          'price',
        ),
      ).rejects.toThrow();

      const readOnlyId = 'cmp_near_readonly';
      await harness.coordinator.createCampaign({
        ...makeSpec({
          campaignId: readOnlyId,
          constraints: [PRICE_LIMIT],
          extractFields: [PRICE_FIELD],
        }),
        commit_authority: 'READ_ONLY',
      });
      await harness.coordinator.reportFact({
        campaignId: readOnlyId,
        targetCallId: `${readOnlyId}:t1`,
        facts: { price: 400 },
      });
      await harness.coordinator.handleFanInBarrier(readOnlyId);
      const readOnlyBlackboard = await harness.coordinator.getBlackboard(
        readOnlyId,
      );
      expect(readOnlyBlackboard.status).toBe('FAILED');
      await expect(
        harness.coordinator.approveNearMiss(
          readOnlyId,
          `${readOnlyId}:t1`,
          'price',
        ),
      ).rejects.toThrow();

      const cancelledId = 'cmp_near_cancel';
      await harness.coordinator.createCampaign(makeSpec({
        campaignId: cancelledId,
        constraints: [PRICE_LIMIT],
        extractFields: [PRICE_FIELD],
      }));
      await harness.coordinator.reportFact({
        campaignId: cancelledId,
        targetCallId: `${cancelledId}:t1`,
        facts: { price: 400 },
      });
      await harness.coordinator.handleFanInBarrier(cancelledId);
      await harness.coordinator.cancelCampaign(cancelledId, 'test cancel');
      await expect(
        harness.coordinator.approveNearMiss(
          cancelledId,
          `${cancelledId}:t1`,
          'price',
        ),
      ).rejects.toThrow();
    } finally {
      await harness.close();
    }
  });

  it('completes INFO_ONLY with near misses exposed and no approval path', async () => {
    const harness = await createTestHarness();
    try {
      const campaignId = 'cmp_near_info';
      await harness.coordinator.createCampaign({
        ...makeSpec({
          campaignId,
          constraints: [PRICE_LIMIT],
          extractFields: [PRICE_FIELD],
        }),
        fan_in_mode: 'INFO_ONLY',
      });
      await harness.coordinator.reportFact({
        campaignId,
        targetCallId: `${campaignId}:t1`,
        facts: { price: 400 },
      });
      const blackboard = await harness.coordinator.handleFanInBarrier(
        campaignId,
      );
      expect(blackboard.status).toBe('FAILED');
      const nearMisses = await harness.coordinator.listNearMisses(campaignId);
      expect(nearMisses).toHaveLength(1);
      await expect(
        harness.coordinator.approveNearMiss(
          campaignId,
          `${campaignId}:t1`,
          'price',
        ),
      ).rejects.toThrow();
    } finally {
      await harness.close();
    }
  });

  it('exposes replayable near misses through the campaign API', async () => {
    const server = await setupServer();
    try {
      const campaignId = 'cmp_api_near';
      await server.harness.coordinator.createCampaign(makeSpec({
        campaignId,
        constraints: [PRICE_LIMIT],
        extractFields: [PRICE_FIELD],
      }));
      await server.harness.coordinator.reportFact({
        campaignId, targetCallId: `${campaignId}:t1`, facts: { price: 400 },
      });
      await server.harness.coordinator.handleFanInBarrier(campaignId);

      const response = await fetch(
        `http://127.0.0.1:${server.port}/v1/swarms/${campaignId}`,
        { headers: { Authorization: `Bearer ${TEST_API_KEY}` } },
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        near_misses: Array<{ target_call_id: string }>;
      };
      expect(body.near_misses[0]?.target_call_id).toBe(`${campaignId}:t1`);
    } finally {
      await server.close();
    }
  });

  it('gate SMS near-miss approval on the flag, PIN, and three-attempt lockout', async () => {
    const harness = await createTestHarness();
    try {
      const campaignId = 'cmp_sms_pin';
      const pin = '123456';
      const userPhone = '+15559990000';
      const twilioNumber = '+15550001111';
      await harness.coordinator.createCampaign(
        makeSpec({
          campaignId,
          constraints: [PRICE_LIMIT],
          extractFields: [PRICE_FIELD],
        }),
        undefined,
        undefined,
        campaignPinDigest(campaignId, pin),
      );
      await harness.coordinator.reportFact({
        campaignId, targetCallId: `${campaignId}:t1`, facts: { price: 400 },
      });
      await harness.coordinator.handleFanInBarrier(campaignId);
      await harness.db.transaction(async (tx) => {
        await new RoutingRepo().upsertRoute(tx, {
          twilio_number: twilioNumber,
          remote_endpoint: userPhone,
          route_kind: 'sms',
          campaign_id: campaignId,
          target_call_id: `${campaignId}:t1`,
          expires_at: '2027-01-01T00:00:00.000Z',
          created_at: '2026-12-02T12:00:00.000Z',
        });
      });
      const router = (enabled: boolean): InboundRouter =>
        new InboundRouter({
          db: harness.db,
          clock: harness.clock,
          routingRepo: new RoutingRepo(),
          coordinator: harness.coordinator,
          webhookIngestor: new WebhookIngestor({
            db: harness.db,
            clock: harness.clock,
            idempotencyRepo: new IdempotencyRepo(),
            coordinator: harness.coordinator,
            logger: harness.logger,
          }),
          smsFactParser: new SmsFactParser({
            llmGateway: harness.llm,
            logger: harness.logger,
          }),
          conversationRelayWsUrl: 'wss://example.test/relay',
          nearMissSmsApprovalEnabled: enabled,
          logger: harness.logger,
        });
      const message = (body: string, sid: string): Record<string, string> => ({
        MessageSid: sid,
        From: userPhone,
        To: twilioNumber,
        Body: body,
      });

      await router(false).routeInboundSms(message('APPROVE price 123456', 'SM1'));
      expect(
        (await harness.coordinator.getBlackboard(campaignId)).best_candidate,
      ).toBeNull();

      const enabled = router(true);
      await enabled.routeInboundSms(message('APPROVE price 000000', 'SM2'));
      await enabled.routeInboundSms(message('APPROVE price 000000', 'SM3'));
      await enabled.routeInboundSms(message('APPROVE price 000000', 'SM4'));
      await enabled.routeInboundSms(message('APPROVE price 123456', 'SM5'));
      expect(
        (await harness.coordinator.getBlackboard(campaignId)).best_candidate,
      ).toBeNull();

      const secondId = 'cmp_sms_ok';
      await harness.coordinator.createCampaign(
        makeSpec({
          campaignId: secondId,
          constraints: [PRICE_LIMIT],
          extractFields: [PRICE_FIELD],
        }),
        undefined,
        undefined,
        campaignPinDigest(secondId, pin),
      );
      await harness.coordinator.reportFact({
        campaignId: secondId,
        targetCallId: `${secondId}:t1`,
        facts: { price: 400 },
      });
      await harness.coordinator.handleFanInBarrier(secondId);
      await harness.db.transaction(async (tx) => {
        await new RoutingRepo().upsertRoute(tx, {
          twilio_number: twilioNumber,
          remote_endpoint: userPhone,
          route_kind: 'sms',
          campaign_id: secondId,
          target_call_id: `${secondId}:t1`,
          expires_at: '2027-01-01T00:00:00.000Z',
          created_at: '2026-12-02T12:00:00.000Z',
        });
      });
      await enabled.routeInboundSms(message('APPROVE price 123456', 'SM6'));
      expect(
        (await harness.coordinator.getBlackboard(secondId)).best_candidate
          ?.target_call_id,
      ).toBe(`${secondId}:t1`);
    } finally {
      await harness.close();
    }
  });
});
