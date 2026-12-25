import { describe, expect, it } from 'vitest';
import {
  CampaignSpecSchema,
  SharedBlackboardSchema,
  type CampaignSpec,
  type SharedBlackboard,
} from '@swarm-voice/contracts';
import { FakeClock } from '../../src/infra/clock.js';
import type { DbClient, DbTransaction } from '../../src/infra/db/client.js';
import type { IdempotencyRepo } from '../../src/infra/db/repositories/idempotency.repo.js';
import { createLogger } from '../../src/infra/logger.js';
import {
  buildShipperSms,
  ShipperNotifier,
} from '../../src/modules/channel-router/shipper-notifier.js';

const NOW = '2026-12-10T12:00:00.000Z';
const ETA = '2026-12-10T18:00:00.000Z';

function buildSpec(): CampaignSpec {
  return CampaignSpecSchema.parse({
    campaign_id: 'cmp_freight',
    plugin_id: 'freight-swarm',
    goal: 'Check in on Load 1042',
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: {},
    targets: [
      {
        id: 'driver_1',
        name: 'Driver Mike',
        phone: '+15551234567',
        metadata: {
          load_id: '1042',
          milestone: 'in_transit',
          shipper_phone: '+15559876543',
          scheduled_eta: ETA,
        },
      },
    ],
  });
}

function buildBlackboard(facts: Record<string, unknown>): SharedBlackboard {
  return SharedBlackboardSchema.parse({
    campaign_id: 'cmp_freight',
    status: 'COMPLETED',
    blackboard_version: 3,
    directive: 'CAMPAIGN_DONE',
    best_candidate: {
      target_call_id: 'cmp_freight:driver_1',
      target_name: 'Driver Mike',
      score: 100,
      facts,
      caveats: [],
      updated_at: NOW,
    },
    lock_state: { status: 'UNLOCKED' },
    verified_user_facts: {},
    active_call_count: 0,
    updated_at: NOW,
  });
}

describe('buildShipperSms', () => {
  it('sends the ETA only for a verified GREEN', () => {
    const body = buildShipperSms({
      loadId: '1042',
      loadStatus: 'GREEN',
      milestone: 'in_transit',
      currentCity: 'Denver',
      etaIso: ETA,
    });
    expect(body).toContain(ETA);
    expect(body).toContain('on schedule');
  });

  it('sends a revised ETA for a verified YELLOW delay', () => {
    const body = buildShipperSms({ loadId: '1042', loadStatus: 'YELLOW', etaIso: ETA });
    expect(body).toContain('delayed');
    expect(body).toContain(ETA);
  });

  it('never invents an ETA on RED or unknown status', () => {
    const red = buildShipperSms({ loadId: '1042', loadStatus: 'RED', etaIso: ETA });
    const unknown = buildShipperSms({ loadId: '1042', loadStatus: null, etaIso: ETA });
    expect(red).toBe('Update pending from dispatch on Load 1042.');
    expect(unknown).toBe('Update pending from dispatch on Load 1042.');
    expect(red).not.toContain(ETA);
    expect(unknown).not.toContain(ETA);
  });
});

describe('ShipperNotifier', () => {
  it('sends once per campaign and never after a RED flip', async () => {
    const claimed = new Set<string>();
    const idempotencyRepo: IdempotencyRepo = {
      async tryClaim(_tx, key) {
        if (claimed.has(key)) {
          return false;
        }
        claimed.add(key);
        return true;
      },
    };
    const tx = {
      dialect: 'sqlite' as const,
      query: async () => [],
      execute: async () => ({ rowCount: 1 }),
    } satisfies DbTransaction;
    const db: DbClient = {
      ...tx,
      transaction: async (run) => run(tx),
      execRaw: async () => {},
      close: async () => {},
    };
    const sent: Array<{ to: string; body: string }> = [];
    const notifier = new ShipperNotifier({
      db,
      idempotencyRepo,
      twilioGateway: {
        dialConferenceTarget: async () => ({ callSid: 'CA_1' }),
        attachAiParticipant: async () => ({ callSid: 'CA_AI' }),
        setParticipantHold: async () => {},
        setParticipantMuted: async () => {},
        completeConference: async () => {},
        bridgeUserTakeover: async () => ({ callSid: 'CA_B' }),
        disconnectParticipant: async () => {},
        dialUserHitl: async () => ({ callSid: 'CA_U' }),
        cancelCall: async () => {},
        redirectCall: async () => {},
        listConferenceParticipants: async () => [],
        sendSms: async (options) => {
          sent.push({ to: options.to, body: options.body });
          return { messageSid: 'SM_1' };
        },
        mintVoiceToken: async () => 'tok',
      },
      clock: new FakeClock(NOW),
      logger: createLogger('silent'),
      fromNumber: '+15550001111',
    });

    await notifier.notifyOnCampaignCompleted(
      buildSpec(),
      buildBlackboard({ load_status: 'GREEN', eta_iso: ETA }),
    );
    await notifier.notifyOnCampaignCompleted(
      buildSpec(),
      buildBlackboard({ load_status: 'RED', eta_iso: ETA }),
    );

    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('+15559876543');
    expect(sent[0]?.body).toContain(ETA);
  });
});
