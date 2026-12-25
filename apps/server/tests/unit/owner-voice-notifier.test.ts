import { describe, expect, it, vi } from 'vitest';
import type { CampaignSpec } from '@swarm-voice/contracts';
import { FakeClock, toUtcIso } from '../../src/infra/clock.js';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { OutboxRepo } from '../../src/infra/db/repositories/outbox.repo.js';
import {
  OWNER_USER_KEY,
  UserEndpointRepo,
} from '../../src/infra/db/repositories/user-endpoint.repo.js';
import { SqliteClient } from '../../src/infra/db/sqlite-client.js';
import type { DbClient } from '../../src/infra/db/client.js';
import { buildTerminalCallSummary } from '../../src/modules/channel-router/terminal-call-summary.js';
import { OutboxDispatcher } from '../../src/modules/coordinator/outbox-dispatcher.js';
import { OwnerVoiceNotifier } from '../../src/modules/coordinator/owner-voice-notifier.js';
import type { TwilioGateway } from '../../src/infra/twilio/twilio-gateway.js';

function makeSpec(): CampaignSpec {
  return {
    campaign_id: 'cmp_owner',
    plugin_id: 'quote-swarm',
    goal: 'Collect quotes',
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: {
      ring_timeout_ms: 14_000,sms_fallback: false,
    },
    targets: [{ id: 't1', name: 'Alpha', phone: '+14155550101' }],
    max_concurrency: 1,
    fan_in_mode: 'COLLECT_AND_RANK',
    commit_authority: 'AUTO_COMMIT',
  };
}

async function seedCampaign(
  db: DbClient,
  coordinator: { createCampaign: (spec: CampaignSpec) => Promise<unknown> },
  userEndpoint?: string,
): Promise<void> {
  await coordinator.createCampaign(makeSpec());
  if (userEndpoint !== undefined) {
    await db.transaction((tx) =>
      new UserEndpointRepo().upsert(tx, {
        id: `ue_${userEndpoint}`,
        userKey: OWNER_USER_KEY,
        kind: 'phone',
        address: userEndpoint,
        createdAt: '2026-12-02T12:00:00.000Z',
      }),
    );
  }
}

function makeTwilio(): TwilioGateway {
  return {
    dialConferenceTarget: vi.fn().mockResolvedValue({ callSid: 'CA_conf' }),
    attachAiParticipant: vi.fn().mockResolvedValue({ callSid: 'CA_ai' }),
    dialUserHitl: vi.fn().mockResolvedValue({ callSid: 'CA_owner' }),
    setParticipantHold: vi.fn().mockResolvedValue(undefined),
    bridgeUserTakeover: vi.fn().mockResolvedValue({ participantCallSid: 'CA_take' }),
    disconnectParticipant: vi.fn().mockResolvedValue(undefined),
    sendSms: vi.fn().mockResolvedValue(undefined),
    cancelCall: vi.fn().mockResolvedValue(undefined),
    redirectCall: vi.fn().mockResolvedValue(undefined),
    listConferenceParticipants: vi.fn().mockResolvedValue([]),
    setParticipantMuted: vi.fn().mockResolvedValue(undefined),
    completeConference: vi.fn().mockResolvedValue(undefined),
    mintVoiceToken: vi.fn().mockReturnValue('token'),
  };
}

describe('OwnerVoiceNotifier', () => {
  it('enqueues exactly one terminal owner call through the durable outbox', async () => {
    const harness = await import('../harness/test-harness.js').then((m) =>
      m.createTestHarness(),
    );
    try {
      await seedCampaign(harness.db, harness.coordinator, '+15559990000');
      const notifier = new OwnerVoiceNotifier({
        db: harness.db,
        clock: harness.clock,
        outboxRepo: new OutboxRepo(),
        userEndpointRepo: new UserEndpointRepo(),
        publicBaseUrl: 'https://example.test',
        twilioFromNumber: '+15550001111',
      });
      const first = await notifier.notifyTerminal({
        campaignId: 'cmp_owner',
        status: 'BOOKED',
        reason: 'COMMIT_CONFIRMED',
      });
      expect(first).toEqual({ enqueued: true, reason: 'ENQUEUED' });
      const second = await notifier.notifyTerminal({
        campaignId: 'cmp_owner',
        status: 'BOOKED',
        reason: 'COMMIT_CONFIRMED',
      });
      expect(second).toEqual({ enqueued: false, reason: 'ALREADY_ENQUEUED' });

      const rows = await harness.db.query<{
        effect_type: string;
        payload_json: string;
        status: string;
      }>('SELECT effect_type, payload_json, status FROM effect_outbox');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.effect_type).toBe('DIAL_TERMINAL_OWNER');
      expect(rows[0]?.status).toBe('PENDING');
      const payload = JSON.parse(rows[0]?.payload_json ?? '{}') as Record<
        string,
        string
      >;
      expect(payload['to']).toBe('+15559990000');
      expect(payload['twimlUrl']).toBe(
        'https://example.test/twiml/terminal/cmp_owner',
      );
      expect(JSON.stringify(rows)).not.toContain('pin');
    } finally {
      await harness.close();
    }
  });

  it('does not enqueue when the campaign has no owner phone', async () => {
    const harness = await import('../harness/test-harness.js').then((m) =>
      m.createTestHarness(),
    );
    try {
      await seedCampaign(harness.db, harness.coordinator);
      const notifier = new OwnerVoiceNotifier({
        db: harness.db,
        clock: harness.clock,
        outboxRepo: new OutboxRepo(),
        userEndpointRepo: new UserEndpointRepo(),
        publicBaseUrl: 'https://example.test',
        twilioFromNumber: '+15550001111',
      });
      const result = await notifier.notifyTerminal({
        campaignId: 'cmp_owner',
        status: 'FAILED',
        reason: 'NO_CONSTRAINT_SATISFYING_CANDIDATE',
      });
      expect(result).toEqual({ enqueued: false, reason: 'NO_OWNER_PHONE' });
      const rows = await harness.db.query('SELECT effect_id FROM effect_outbox');
      expect(rows).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });

  it('never redials a one-attempt terminal effect after a lost claim', async () => {
    const db = new SqliteClient(':memory:');
    await runMigrations(db);
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const outboxRepo = new OutboxRepo();
    const twilio = makeTwilio();
    const nowIso = toUtcIso(clock.nowMs());
    await db.transaction(async (tx) => {
      await outboxRepo.enqueue(tx, {
        effectId: 'terminal_owner_cmp_owner',
        campaignId: 'cmp_owner',
        targetCallId: null,
        commandId: null,
        effectType: 'DIAL_TERMINAL_OWNER',
        payloadJson: JSON.stringify({
          to: '+15559990000',
          from: '+15550001111',
          twimlUrl: 'https://example.test/twiml/terminal/cmp_owner',
          statusCallbackUrl: 'https://example.test/v1/webhooks/twilio/status',
        }),
        nowIso,
      });
    });
    const dispatcher = new OutboxDispatcher({
      db,
      outboxRepo,
      clock,
      twilioGateway: twilio,
      generateToken: () => 'tok-1',
    });
    await dispatcher.dispatchPending();
    expect(twilio.dialUserHitl).toHaveBeenCalledTimes(1);

    await db.execute(
      `UPDATE effect_outbox
       SET status = 'CLAIMED', claim_expires_at = $1, attempt_count = 2
       WHERE effect_id = $2`,
      ['2026-12-02T11:00:00.000Z', 'terminal_owner_cmp_owner'],
    );
    const summary = await dispatcher.dispatchPending();
    expect(summary.unresolved).toBe(1);
    expect(twilio.dialUserHitl).toHaveBeenCalledTimes(1);
    await db.close();
  });
});

describe('buildTerminalCallSummary', () => {
  it('summarizes booked, info-only, and near-miss outcomes concisely', () => {
    expect(
      buildTerminalCallSummary({
        status: 'BOOKED',
        fanInMode: 'FIRST_MATCH',
        bestCandidateName: 'Alpha',
        confirmationRef: 'CONF-1',
        nearMisses: [],
      }),
    ).toContain('Confirmation CONF-1');
    expect(
      buildTerminalCallSummary({
        status: 'COMPLETED',
        fanInMode: 'INFO_ONLY',
        bestCandidateName: null,
        confirmationRef: null,
        nearMisses: [],
      }),
    ).toContain('information-only');
    expect(
      buildTerminalCallSummary({
        status: 'FAILED',
        fanInMode: 'COLLECT_AND_RANK',
        bestCandidateName: null,
        confirmationRef: null,
        nearMisses: [
          {
            target_call_id: 'cmp_owner:t1',
            target_name: 'Alpha',
            failed_constraint_count: 1,
            normalized_violation_sum: 0.1,
            violations: [
              {
                field: 'price',
                operator: 'lte',
                expected: 300,
                actual: 330,
                delta: 0.1,
              },
            ],
            facts: {},
            caveats: [],
          },
        ],
      }),
    ).toContain('closest offer was Alpha');
  });
});
