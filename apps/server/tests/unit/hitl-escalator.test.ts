import { describe, expect, it, vi } from 'vitest';
import type { CoordinatorEvent } from '@swarm-voice/contracts';
import { FakeClock } from '../../src/infra/clock.js';
import type { DbClient } from '../../src/infra/db/client.js';
import type { HitlEscalationRow, HitlRepo } from '../../src/infra/db/repositories/hitl.repo.js';
import type { Logger } from '../../src/infra/logger.js';
import type { TwilioGateway } from '../../src/infra/twilio/twilio-gateway.js';
import {
  hashFactKeys,
  normalizeFactKeys,
} from '../../src/modules/hitl-escalator/fact-key-normalizer.js';
import {
  HitlEscalatorService,
  type HitlCoordinatorPort,
} from '../../src/modules/hitl-escalator/hitl-escalator.service.js';
import { buildUserCallPrompt } from '../../src/modules/hitl-escalator/user-call-prompt.js';

function createMockLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  } as unknown as Logger;
}

function createMockTwilio(): TwilioGateway & {
  readonly calls: {
    hold: Array<{ conferenceSid: string; callSid: string; hold: boolean }>;
    dialUserHitl: number;
    cancelCall: string[];
    sendSms: Array<{ to: string; body: string }>;
  };
} {
  const calls = {
    hold: [] as Array<{ conferenceSid: string; callSid: string; hold: boolean }>,
    dialUserHitl: 0,
    cancelCall: [] as string[],
    sendSms: [] as Array<{ to: string; body: string }>,
  };

  return {
    calls,
    dialConferenceTarget: vi.fn().mockResolvedValue({ callSid: 'CA_BIZ' }),
    attachAiParticipant: vi.fn().mockResolvedValue({ callSid: 'CA_AI' }),
    setParticipantHold: vi.fn().mockImplementation(async (opts) => {
      calls.hold.push({
        conferenceSid: opts.conferenceSid,
        callSid: opts.callSid,
        hold: opts.hold,
      });
    }),
    bridgeUserTakeover: vi.fn().mockResolvedValue({ callSid: 'CA_BRIDGE' }),
    disconnectParticipant: vi.fn().mockResolvedValue(undefined),
    dialUserHitl: vi.fn().mockImplementation(async () => {
      calls.dialUserHitl += 1;
      return { callSid: `CA_USER_${String(calls.dialUserHitl)}` };
    }),
    cancelCall: vi.fn().mockImplementation(async (callSid: string) => {
      calls.cancelCall.push(callSid);
    }),
    sendSms: vi.fn().mockImplementation(async (opts) => {
      calls.sendSms.push({ to: opts.to, body: opts.body });
      return { messageSid: 'SM_1' };
    }),
    mintVoiceToken: vi.fn().mockResolvedValue('tok'),
  };
}

function createInMemoryHitlDeps(): {
  readonly db: DbClient;
  readonly hitlRepo: HitlRepo;
  readonly rows: Map<string, HitlEscalationRow>;
} {
  const rows = new Map<string, HitlEscalationRow>();
  const db: DbClient = {
    dialect: 'sqlite',
    query: vi.fn(),
    execute: vi.fn(),
    transaction: async <T>(fn: (tx: never) => Promise<T>): Promise<T> => fn({} as never),
    execRaw: vi.fn(),
    close: vi.fn(),
  };

  const hitlRepo = {
    findOrCreateOpen: vi.fn().mockImplementation(async (_tx, params) => {
      for (const existing of rows.values()) {
        if (
          existing.campaign_id === params.campaignId &&
          existing.fact_key_hash === params.factKeyHash &&
          ['PENDING', 'RINGING', 'SMS_SENT'].includes(existing.status)
        ) {
          return { escalation: existing, created: false };
        }
      }
      const created: HitlEscalationRow = {
        escalation_id: params.escalationId,
        campaign_id: params.campaignId,
        fact_key_hash: params.factKeyHash,
        missing_fact_keys_json: params.missingFactKeysJson,
        status: 'PENDING',
        user_call_sid: null,
        ring_started_at: null,
        resolved_facts_json: null,
        created_at: params.nowIso,
        updated_at: params.nowIso,
      };
      rows.set(created.escalation_id, created);
      return { escalation: created, created: true };
    }),
    markRinging: vi.fn().mockImplementation(async (_tx, id: string, callSid: string, nowIso: string) => {
      const row = rows.get(id);
      if (row) {
        rows.set(id, { ...row, status: 'RINGING', user_call_sid: callSid, ring_started_at: nowIso });
      }
    }),
    markSmsSent: vi.fn().mockImplementation(async (_tx, id: string, nowIso: string) => {
      const row = rows.get(id);
      if (row) {
        rows.set(id, { ...row, status: 'SMS_SENT', updated_at: nowIso });
      }
    }),
    resolve: vi.fn().mockImplementation(async (_tx, id: string, factsJson: string, nowIso: string) => {
      const row = rows.get(id);
      if (row) {
        rows.set(id, { ...row, status: 'RESOLVED', resolved_facts_json: factsJson, updated_at: nowIso });
      }
    }),
  } as unknown as HitlRepo;

  return { db, hitlRepo, rows };
}

function createMockCoordinator(): HitlCoordinatorPort & {
  readonly events: CoordinatorEvent[];
  readonly appliedFacts: Array<{ campaignId: string; facts: Record<string, unknown> }>;
  readonly checkpoints: Array<{ campaignId: string; targetCallId: string; missingFactKeys: readonly string[] }>;
} {
  const events: CoordinatorEvent[] = [];
  const appliedFacts: Array<{ campaignId: string; facts: Record<string, unknown> }> = [];
  const checkpoints: Array<{
    campaignId: string;
    targetCallId: string;
    missingFactKeys: readonly string[];
  }> = [];

  return {
    events,
    appliedFacts,
    checkpoints,
    emitEvent: vi.fn().mockImplementation(async (event: CoordinatorEvent) => {
      events.push(event);
    }),
    applyVerifiedUserFacts: vi.fn().mockImplementation(async (campaignId, facts) => {
      appliedFacts.push({ campaignId, facts });
    }),
    checkpointAwaitingUserInfo: vi.fn().mockImplementation(async (params) => {
      checkpoints.push(params);
    }),
  };
}

describe('fact-key-normalizer & user-call-prompt', () => {
  it('normalizes and hashes equivalent key sets identically', () => {
    expect(normalizeFactKeys([' VIN ', 'vin', 'Deposit_Approved'])).toEqual([
      'deposit_approved',
      'vin',
    ]);
    expect(hashFactKeys(['VIN', 'deposit_approved'])).toBe(
      hashFactKeys([' deposit_approved ', 'vin']),
    );
  });

  it('builds a concise 10-second ConversationRelay prompt', () => {
    const prompt = buildUserCallPrompt({
      questions: ['What is the VIN?', 'Is a $500 deposit approved?'],
      campaignGoal: 'Book oil change',
    });
    expect(prompt).toContain('10 seconds');
    expect(prompt).toContain('1. What is the VIN?');
    expect(prompt).toContain('2. Is a $500 deposit approved?');
  });
});

describe('HitlEscalatorService', () => {
  it('coalesces identical-key escalations and unholds both legs on answer', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const { db, hitlRepo } = createInMemoryHitlDeps();
    const coordinator = createMockCoordinator();

    const service = new HitlEscalatorService({
      clock,
      db,
      hitlRepo,
      twilio,
      coordinator,
      logger: createMockLogger(),
      fromNumber: '+15550001111',
      twimlBaseUrl: 'https://example.test',
      statusCallbackUrl: 'https://example.test/status',
    });

    const first = await service.escalate({
      campaignId: 'camp_1',
      targetCallId: 'call_1',
      conferenceSid: 'CF_1',
      businessCallSid: 'CA_1',
      missingFactKeys: ['deposit_approved'],
      questionForUser: 'Approve $500 deposit?',
      userPhone: '+15559990000',
      allowHoldAndCallUser: true,
    });

    const second = await service.escalate({
      campaignId: 'camp_1',
      targetCallId: 'call_2',
      conferenceSid: 'CF_2',
      businessCallSid: 'CA_2',
      missingFactKeys: ['DEPOSIT_APPROVED'],
      questionForUser: 'Approve $500 deposit?',
      userPhone: '+15559990000',
      allowHoldAndCallUser: true,
    });

    expect(first.dialInitiated).toBe(true);
    expect(second.dialInitiated).toBe(false);
    expect(second.coalesced).toBe(true);
    expect(second.escalationId).toBe(first.escalationId);
    expect(twilio.calls.dialUserHitl).toBe(1);
    expect(twilio.calls.hold).toEqual([
      { conferenceSid: 'CF_1', callSid: 'CA_1', hold: true },
      { conferenceSid: 'CF_2', callSid: 'CA_2', hold: true },
    ]);

    await service.handleUserAnswered('camp_1', { deposit_approved: true });
    expect(coordinator.appliedFacts).toEqual([
      { campaignId: 'camp_1', facts: { deposit_approved: true } },
    ]);
    expect(twilio.calls.cancelCall).toEqual(['CA_USER_1']);
    expect(twilio.calls.hold.slice(-2)).toEqual([
      { conferenceSid: 'CF_1', callSid: 'CA_1', hold: false },
      { conferenceSid: 'CF_2', callSid: 'CA_2', hold: false },
    ]);
  });

  it('enforces per-campaign active-dial mutex for differently keyed escalations and sends one coalesced SMS on 14s timeout', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const { db, hitlRepo } = createInMemoryHitlDeps();
    const coordinator = createMockCoordinator();

    const service = new HitlEscalatorService({
      clock,
      db,
      hitlRepo,
      twilio,
      coordinator,
      logger: createMockLogger(),
      fromNumber: '+15550001111',
      twimlBaseUrl: 'https://example.test',
      statusCallbackUrl: 'https://example.test/status',
    });

    await service.escalate({
      campaignId: 'camp_2',
      targetCallId: 'call_a',
      conferenceSid: 'CF_A',
      businessCallSid: 'CA_A',
      missingFactKeys: ['vehicle_vin'],
      questionForUser: 'What is your vehicle VIN?',
      userPhone: '+15559990000',
      allowHoldAndCallUser: true,
    });

    const second = await service.escalate({
      campaignId: 'camp_2',
      targetCallId: 'call_b',
      conferenceSid: 'CF_B',
      businessCallSid: 'CA_B',
      missingFactKeys: ['vin_number'],
      questionForUser: 'What is your VIN number?',
      userPhone: '+15559990000',
      allowHoldAndCallUser: true,
    });

    expect(second.status).toBe('COALESCED_TO_ACTIVE_DIAL');
    expect(twilio.calls.dialUserHitl).toBe(1);
    expect(service.getQueuedQuestions('camp_2')).toEqual([
      'What is your vehicle VIN?',
      'What is your VIN number?',
    ]);

    clock.advanceByMs(13_999);
    expect(await service.checkRingTimeout('camp_2')).toBe(false);

    clock.advanceByMs(1);
    expect(await service.checkRingTimeout('camp_2')).toBe(true);

    expect(twilio.calls.cancelCall).toEqual(['CA_USER_1']);
    expect(twilio.calls.hold.slice(-2)).toEqual([
      { conferenceSid: 'CF_A', callSid: 'CA_A', hold: false },
      { conferenceSid: 'CF_B', callSid: 'CA_B', hold: false },
    ]);
    expect(coordinator.checkpoints).toHaveLength(2);
    expect(twilio.calls.sendSms).toHaveLength(1);
    expect(twilio.calls.sendSms[0]?.body).toContain('What is your vehicle VIN?');
    expect(twilio.calls.sendSms[0]?.body).toContain('What is your VIN number?');
  });

  it('skips voice dial and SMS when user_phone is null', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const { db, hitlRepo } = createInMemoryHitlDeps();
    const coordinator = createMockCoordinator();

    const service = new HitlEscalatorService({
      clock,
      db,
      hitlRepo,
      twilio,
      coordinator,
      logger: createMockLogger(),
      fromNumber: '+15550001111',
      twimlBaseUrl: 'https://example.test',
      statusCallbackUrl: 'https://example.test/status',
    });

    const result = await service.escalate({
      campaignId: 'camp_3',
      targetCallId: 'call_3',
      conferenceSid: 'CF_3',
      businessCallSid: 'CA_3',
      missingFactKeys: ['insurance_id'],
      questionForUser: 'What is your insurance ID?',
      userPhone: null,
      allowHoldAndCallUser: true,
    });

    expect(result.status).toBe('AWAITING_USER_INFO');
    expect(result.dialInitiated).toBe(false);
    expect(twilio.calls.dialUserHitl).toBe(0);
    expect(twilio.calls.sendSms).toHaveLength(0);
    expect(twilio.calls.hold).toHaveLength(0);
    expect(coordinator.events.some((e) => e.type === 'HITL_ESCALATED')).toBe(true);
    expect(coordinator.checkpoints).toHaveLength(1);
  });
});
