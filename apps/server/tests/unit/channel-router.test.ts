import { describe, expect, it, vi } from 'vitest';
import type { SharedBlackboard } from '@swarm-voice/contracts';
import { FakeClock } from '../../src/infra/clock.js';
import type { DbClient, DbTransaction } from '../../src/infra/db/client.js';
import type { IdempotencyRepo } from '../../src/infra/db/repositories/idempotency.repo.js';
import type { CallerIdRouteRow, RoutingRepo } from '../../src/infra/db/repositories/routing.repo.js';
import type { ScheduledTimerRow, TimerRepo } from '../../src/infra/db/repositories/timer.repo.js';
import type { Logger } from '../../src/infra/logger.js';
import { InboundRouter } from '../../src/modules/channel-router/inbound-router.js';
import { SmsFactParser } from '../../src/modules/channel-router/sms-fact-parser.js';
import { TimerScheduler } from '../../src/modules/channel-router/timer-scheduler.js';
import { WebhookIngestor } from '../../src/modules/channel-router/webhook-ingestor.js';
import type { SwarmCoordinator } from '../../src/modules/coordinator/swarm-coordinator.js';

function createMockLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  } as unknown as Logger;
}

function createFakeDb(): DbClient {
  const tx = { dialect: 'sqlite' } as unknown as DbTransaction;
  return {
    dialect: 'sqlite',
    transaction: async <T>(fn: (t: DbTransaction) => Promise<T>): Promise<T> => fn(tx),
  } as unknown as DbClient;
}

function createBlackboard(status: SharedBlackboard['status']): SharedBlackboard {
  return {
    campaign_id: 'cmp_1',
    status,
    goal_summary: 'Book oil change',
    blackboard_version: 1,
    verified_user_facts: {},
    best_candidate: null,
    lock_state: {
      locked: false,
      holder_call_id: null,
      lease_token: null,
      lock_expires_at: null,
    },
    active_calls_count: 1,
    updated_at: '2026-12-02T12:00:00.000Z',
  };
}

describe('channel-router', () => {
  it('ignores duplicate (CallSid, SequenceNumber) and MessageSid webhooks', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const claimedKeys = new Set<string>();
    const idempotencyRepo = {
      tryClaim: vi.fn().mockImplementation(async (_tx: DbTransaction, key: string) => {
        if (claimedKeys.has(key)) {
          return false;
        }
        claimedKeys.add(key);
        return true;
      }),
    } as unknown as IdempotencyRepo;

    const scheduleCallback = vi.fn().mockResolvedValue(createBlackboard('ACTIVE'));
    const coordinator = { scheduleCallback } as unknown as SwarmCoordinator;

    const ingestor = new WebhookIngestor({
      db: createFakeDb(),
      clock,
      idempotencyRepo,
      coordinator,
      logger: createMockLogger(),
    });

    const ctx = {
      campaignId: 'cmp_1',
      targetCallId: 'call_1',
      attemptCount: 1,
      expiresAtIso: '2026-12-02T13:00:00.000Z',
    };

    const first = await ingestor.ingestVoiceStatus(
      { CallSid: 'CA_1', SequenceNumber: '1', CallStatus: 'completed' },
      ctx,
    );
    const second = await ingestor.ingestVoiceStatus(
      { CallSid: 'CA_1', SequenceNumber: '1', CallStatus: 'completed' },
      ctx,
    );

    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.action).toBe('ignored');

    const sms1 = await ingestor.claimSmsWebhook({
      MessageSid: 'SM_1',
      From: '+15550001',
      To: '+15550002',
      Body: 'vin: 12345',
    });
    const sms2 = await ingestor.claimSmsWebhook({
      MessageSid: 'SM_1',
      From: '+15550001',
      To: '+15550002',
      Body: 'vin: 12345',
    });

    expect(sms1.claimed).toBe(true);
    expect(sms2.claimed).toBe(false);
  });

  it('schedules capped CALLBACK_DUE retries on AMD machine_start and dropped calls', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const claimedKeys = new Set<string>();
    const idempotencyRepo = {
      tryClaim: vi.fn().mockImplementation(async (_tx: DbTransaction, key: string) => {
        if (claimedKeys.has(key)) {
          return false;
        }
        claimedKeys.add(key);
        return true;
      }),
    } as unknown as IdempotencyRepo;

    const scheduleCallback = vi.fn().mockResolvedValue(createBlackboard('ACTIVE'));
    const coordinator = { scheduleCallback } as unknown as SwarmCoordinator;

    const ingestor = new WebhookIngestor({
      db: createFakeDb(),
      clock,
      idempotencyRepo,
      coordinator,
      logger: createMockLogger(),
      maxCallAttempts: 3,
      baseBackoffMs: 60_000,
    });

    const amdRes = await ingestor.ingestVoiceStatus(
      { CallSid: 'CA_2', SequenceNumber: '1', CallStatus: 'in-progress', AnsweredBy: 'machine_start' },
      {
        campaignId: 'cmp_1',
        targetCallId: 'call_1',
        attemptCount: 1,
        expiresAtIso: '2026-12-02T13:00:00.000Z',
      },
    );
    expect(amdRes.action).toBe('voicemail_retry_scheduled');
    expect(scheduleCallback).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignId: 'cmp_1',
        targetCallId: 'call_1',
        fireAtIso: '2026-12-02T12:01:00.000Z',
        reason: 'VOICEMAIL_LEFT',
      }),
    );

    const cappedRes = await ingestor.ingestVoiceStatus(
      { CallSid: 'CA_3', SequenceNumber: '1', CallStatus: 'no-answer' },
      {
        campaignId: 'cmp_1',
        targetCallId: 'call_1',
        attemptCount: 3,
        expiresAtIso: '2026-12-02T13:00:00.000Z',
      },
    );
    expect(cappedRes.action).toBe('processed');
    expect(scheduleCallback).toHaveBeenCalledTimes(1);
  });

  it('routes inbound calls via caller_id_routes and parses SMS replies', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const route: CallerIdRouteRow = {
      twilio_number: '+15559990000',
      remote_endpoint: '+15551112222',
      route_kind: 'voice',
      campaign_id: 'cmp_1',
      target_call_id: 'call_1',
      expires_at: '2026-12-02T13:00:00.000Z',
      created_at: '2026-12-02T11:50:00.000Z',
    };

    const routingRepo = {
      findActiveRoute: vi.fn().mockResolvedValue(route),
    } as unknown as RoutingRepo;

    const getBlackboard = vi
      .fn()
      .mockResolvedValueOnce(createBlackboard('ACTIVE'))
      .mockResolvedValueOnce(createBlackboard('BOOKED'))
      .mockResolvedValueOnce(createBlackboard('AWAITING_CALLBACKS'));
    const reportFact = vi.fn().mockResolvedValue(createBlackboard('ACTIVE'));
    const applyVerifiedUserFacts = vi.fn().mockResolvedValue(undefined);
    const scheduleCallback = vi.fn().mockResolvedValue(createBlackboard('ACTIVE'));

    const coordinator = {
      getBlackboard,
      reportFact,
      applyVerifiedUserFacts,
      scheduleCallback,
    } as unknown as SwarmCoordinator;

    const idempotencyRepo = {
      tryClaim: vi.fn().mockResolvedValue(true),
    } as unknown as IdempotencyRepo;

    const logger = createMockLogger();
    const webhookIngestor = new WebhookIngestor({
      db: createFakeDb(),
      clock,
      idempotencyRepo,
      coordinator,
      logger,
    });
    const smsFactParser = new SmsFactParser({ logger });

    const router = new InboundRouter({
      db: createFakeDb(),
      clock,
      routingRepo,
      coordinator,
      webhookIngestor,
      smsFactParser,
      conversationRelayWsUrl: 'wss://example.com/ws/relay',
      logger,
    });

    const activeCall = await router.routeInboundCall({
      fromNumber: '+15551112222',
      toNumber: '+15559990000',
    });
    expect(activeCall.routed).toBe(true);
    expect(activeCall.twiml).toContain('<ConversationRelay');

    const bookedCall = await router.routeInboundCall({
      fromNumber: '+15551112222',
      toNumber: '+15559990000',
    });
    expect(bookedCall.routed).toBe(false);
    expect(bookedCall.twiml).toContain('<Hangup/>');

    const smsResult = await router.routeInboundSms({
      MessageSid: 'SM_99',
      From: '+15551112222',
      To: '+15559990000',
      Body: 'vehicle_vin: 1HGCM82633A004352',
    });
    expect(smsResult.routed).toBe(true);
    expect(smsResult.facts).toEqual({ vehicle_vin: '1HGCM82633A004352' });
    expect(reportFact).toHaveBeenCalledTimes(1);
    expect(scheduleCallback).toHaveBeenCalledTimes(1);
  });

  it('claims due timers atomically with FakeClock and dispatches to coordinator/hitl', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const dueTimer: ScheduledTimerRow = {
      timer_id: 'tm_1',
      campaign_id: 'cmp_1',
      target_call_id: null,
      timer_type: 'HITL_RING_TIMEOUT',
      payload_json: '{}',
      fire_at: '2026-12-02T12:00:14.000Z',
      status: 'PENDING',
      claimed_at: null,
      created_at: '2026-12-02T12:00:00.000Z',
    };

    const timerRepo = {
      claimDueTimers: vi.fn().mockImplementation(async (_db: DbClient, nowIso: string) => {
        if (nowIso >= dueTimer.fire_at && dueTimer.status === 'PENDING') {
          return [{ ...dueTimer, status: 'CLAIMED', claimed_at: nowIso }];
        }
        return [];
      }),
      markFired: vi.fn().mockResolvedValue(undefined),
    } as unknown as TimerRepo;

    const checkRingTimeout = vi.fn().mockResolvedValue(true);
    const hitlEscalator = { checkRingTimeout } as unknown as HitlEscalator;
    const coordinator = {} as unknown as SwarmCoordinator;

    const scheduler = new TimerScheduler({
      db: createFakeDb(),
      clock,
      timerRepo,
      coordinator,
      hitlEscalator,
      logger: createMockLogger(),
    });

    expect(await scheduler.tick()).toBe(0);
    clock.advanceByMs(14_000);
    expect(await scheduler.tick()).toBe(1);
    expect(checkRingTimeout).toHaveBeenCalledWith('cmp_1');
    expect(timerRepo.markFired).toHaveBeenCalledTimes(1);
  });
});
