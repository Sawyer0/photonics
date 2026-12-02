import { z } from 'zod';
import { toUtcIso, type Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { IdempotencyRepo } from '../../infra/db/repositories/idempotency.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { SwarmCoordinator } from '../coordinator/swarm-coordinator.js';

export const twilioVoiceStatusSchema = z.object({
  CallSid: z.string().min(1),
  SequenceNumber: z.string().min(1),
  CallStatus: z.string().min(1),
  AnsweredBy: z.string().optional(),
  From: z.string().optional(),
  To: z.string().optional(),
});

export const twilioSmsWebhookSchema = z.object({
  MessageSid: z.string().min(1),
  From: z.string().min(1),
  To: z.string().min(1),
  Body: z.string(),
});

export type TwilioVoiceStatusPayload = z.infer<typeof twilioVoiceStatusSchema>;
export type TwilioSmsWebhookPayload = z.infer<typeof twilioSmsWebhookSchema>;

export interface CallWebhookContext {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly attemptCount: number;
  readonly expiresAtIso: string;
}

export interface WebhookIngestorOptions {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly idempotencyRepo: IdempotencyRepo;
  readonly coordinator: SwarmCoordinator;
  readonly logger: Logger;
  readonly maxCallAttempts?: number;
  readonly baseBackoffMs?: number;
}

export interface WebhookIngestResult {
  readonly accepted: boolean;
  readonly duplicate: boolean;
  readonly action: 'ignored' | 'retry_scheduled' | 'voicemail_retry_scheduled' | 'processed';
}

const RETRYABLE_CALL_STATUSES = new Set(['busy', 'no-answer', 'failed', 'canceled']);
const MACHINE_AMD_RESULTS = new Set(['machine_start', 'machine_end_beep']);

export class WebhookIngestor {
  private readonly db: DbClient;
  private readonly clock: Clock;
  private readonly idempotencyRepo: IdempotencyRepo;
  private readonly coordinator: SwarmCoordinator;
  private readonly logger: Logger;
  private readonly maxCallAttempts: number;
  private readonly baseBackoffMs: number;

  public constructor(options: WebhookIngestorOptions) {
    this.db = options.db;
    this.clock = options.clock;
    this.idempotencyRepo = options.idempotencyRepo;
    this.coordinator = options.coordinator;
    this.logger = options.logger;
    this.maxCallAttempts = options.maxCallAttempts ?? 3;
    this.baseBackoffMs = options.baseBackoffMs ?? 60_000;
  }

  public async ingestVoiceStatus(
    rawPayload: unknown,
    context: CallWebhookContext,
  ): Promise<WebhookIngestResult> {
    const payload = twilioVoiceStatusSchema.parse(rawPayload);
    const key = `voice:${payload.CallSid}:${payload.SequenceNumber}`;
    const claimed = await this.claimIdempotencyKey(key, 'twilio_voice_status');
    if (!claimed) {
      this.logger.info(
        {
          event: 'webhook_duplicate_ignored',
          campaign_id: context.campaignId,
          target_call_id: context.targetCallId,
          idempotency_key: key,
        },
        'Ignoring duplicate Twilio voice status webhook',
      );
      return { accepted: true, duplicate: true, action: 'ignored' };
    }

    if (payload.AnsweredBy !== undefined && MACHINE_AMD_RESULTS.has(payload.AnsweredBy)) {
      const scheduled = await this.scheduleCappedRetry(context, 'VOICEMAIL_LEFT');
      return {
        accepted: true,
        duplicate: false,
        action: scheduled ? 'voicemail_retry_scheduled' : 'processed',
      };
    }

    const normalizedStatus = payload.CallStatus.toLowerCase();
    if (RETRYABLE_CALL_STATUSES.has(normalizedStatus)) {
      const scheduled = await this.scheduleCappedRetry(context, 'CALL_DROPPED');
      return {
        accepted: true,
        duplicate: false,
        action: scheduled ? 'retry_scheduled' : 'processed',
      };
    }

    return { accepted: true, duplicate: false, action: 'processed' };
  }

  public async claimSmsWebhook(rawPayload: unknown): Promise<{
    readonly claimed: boolean;
    readonly payload: TwilioSmsWebhookPayload;
  }> {
    const payload = twilioSmsWebhookSchema.parse(rawPayload);
    const key = `sms:${payload.MessageSid}`;
    const claimed = await this.claimIdempotencyKey(key, 'twilio_sms');
    return { claimed, payload };
  }

  private async claimIdempotencyKey(key: string, source: string): Promise<boolean> {
    const nowIso = this.clock.now().toISOString();
    return this.db.transaction(async (tx) => {
      return this.idempotencyRepo.tryClaim(tx, key, source, nowIso);
    });
  }

  private async scheduleCappedRetry(
    context: CallWebhookContext,
    reason: 'VOICEMAIL_LEFT' | 'CALL_DROPPED',
  ): Promise<boolean> {
    if (context.attemptCount >= this.maxCallAttempts) {
      this.logger.info(
        {
          event: 'call_retry_cap_reached',
          campaign_id: context.campaignId,
          target_call_id: context.targetCallId,
          attempt_count: context.attemptCount,
        },
        'Max call attempts reached; skipping callback retry',
      );
      return false;
    }

    const delayMs = this.baseBackoffMs * Math.pow(2, Math.max(0, context.attemptCount - 1));
    const fireAtMs = this.clock.nowMs() + delayMs;
    const expiresAtMs = Date.parse(context.expiresAtIso);
    if (Number.isFinite(expiresAtMs) && fireAtMs >= expiresAtMs) {
      this.logger.info(
        {
          event: 'call_retry_past_expiry',
          campaign_id: context.campaignId,
          target_call_id: context.targetCallId,
        },
        'Calculated retry time exceeds campaign expires_at; skipping retry',
      );
      return false;
    }

    const fireAtIso = toUtcIso(fireAtMs);
    await this.coordinator.scheduleCallback({
      campaignId: context.campaignId,
      targetCallId: context.targetCallId,
      fireAtIso,
      resumeAnchor: {
        turn_index: 0,
        summary: reason,
        captured_at: toUtcIso(this.clock.nowMs()),
      },
      reason,
    });
    return true;
  }
}
