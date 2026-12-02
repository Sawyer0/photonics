import { describe, expect, it, vi } from 'vitest';
import { FakeClock } from '../../src/infra/clock.js';
import type { DbTransaction } from '../../src/infra/db/client.js';
import { WebhookIngestor } from '../../src/modules/channel-router/webhook-ingestor.js';
import type { SwarmCoordinator } from '../../src/modules/coordinator/swarm-coordinator.js';
import {
  createBlackboard,
  createFakeDb,
  createIdempotencyRepo,
  createMockLogger,
} from '../harness/channel-router-test-harness.js';

describe('WebhookIngestor', () => {
  it('ignores duplicate voice-status and SMS webhooks', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const idempotencyRepo = createIdempotencyRepo();
    const scheduleCallback = vi.fn().mockResolvedValue(createBlackboard('ACTIVE'));
    const updateCallCheckpointStatus = vi.fn().mockResolvedValue(undefined);
    const coordinator = {
      scheduleCallback,
      updateCallCheckpointStatus,
    } as unknown as SwarmCoordinator;
    const ingestor = new WebhookIngestor({
      db: createFakeDb(),
      clock,
      idempotencyRepo,
      coordinator,
      logger: createMockLogger(),
    });
    const context = {
      campaignId: 'cmp_1',
      targetCallId: 'call_1',
      attemptCount: 1,
      expiresAtIso: '2026-12-02T13:00:00.000Z',
    };

    const first = await ingestor.ingestVoiceStatus(
      { CallSid: 'CA_1', SequenceNumber: '1', CallStatus: 'completed' },
      context,
    );
    const second = await ingestor.ingestVoiceStatus(
      { CallSid: 'CA_1', SequenceNumber: '1', CallStatus: 'completed' },
      context,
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
    const idempotencyRepo = createIdempotencyRepo();
    const scheduleCallback = vi.fn().mockResolvedValue(createBlackboard('ACTIVE'));
    const updateCallCheckpointStatus = vi.fn().mockResolvedValue(undefined);
    const coordinator = {
      scheduleCallback,
      updateCallCheckpointStatus,
    } as unknown as SwarmCoordinator;
    const ingestor = new WebhookIngestor({
      db: createFakeDb(),
      clock,
      idempotencyRepo,
      coordinator,
      logger: createMockLogger(),
      maxCallAttempts: 3,
      baseBackoffMs: 60_000,
      random: () => 0.5,
    });

    const amdRes = await ingestor.ingestVoiceStatus(
      {
        CallSid: 'CA_2',
        SequenceNumber: '1',
        CallStatus: 'in-progress',
        AnsweredBy: 'machine_start',
      },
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
});
