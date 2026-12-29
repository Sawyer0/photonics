import { z } from 'zod';
import type { CallStatus } from '@swarm-voice/contracts';
import { toUtcIso, type Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { CampaignRepo } from '../../infra/db/repositories/campaign.repo.js';
import type { IdempotencyRepo } from '../../infra/db/repositories/idempotency.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import type { ActorRegistry } from '../call-actor/actor-registry.js';
import type { SwarmCoordinator } from '../coordinator/swarm-coordinator.js';
import { handleFreightMachineStart } from './freight-voicemail.js';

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
  readonly random?: () => number;
  readonly actorRegistry?: ActorRegistry;
  readonly twilioGateway?: TwilioGateway;
  readonly campaignRepo?: CampaignRepo;
  readonly fromNumber?: string;
  readonly onVoicemailSmsSent?: (info: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly note: string;
  }) => Promise<void>;
}

export interface WebhookIngestResult {
  readonly accepted: boolean;
  readonly duplicate: boolean;
  readonly action:
    | 'ignored'
    | 'retry_scheduled'
    | 'voicemail_retry_scheduled'
    | 'machine_hangup_sms'
    | 'processed';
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
  private readonly random: () => number;
  private readonly actorRegistry: ActorRegistry | undefined;
  private readonly twilioGateway: TwilioGateway | undefined;
  private readonly campaignRepo: CampaignRepo | undefined;
  private readonly fromNumber: string | undefined;
  private readonly onVoicemailSmsSent: WebhookIngestorOptions['onVoicemailSmsSent'];

  public constructor(options: WebhookIngestorOptions) {
    this.db = options.db;
    this.clock = options.clock;
    this.idempotencyRepo = options.idempotencyRepo;
    this.coordinator = options.coordinator;
    this.logger = options.logger;
    this.maxCallAttempts = options.maxCallAttempts ?? 3;
    this.baseBackoffMs = options.baseBackoffMs ?? 60_000;
    this.random = options.random ?? Math.random;
    this.actorRegistry = options.actorRegistry;
    this.twilioGateway = options.twilioGateway;
    this.campaignRepo = options.campaignRepo;
    this.fromNumber = options.fromNumber;
    this.onVoicemailSmsSent = options.onVoicemailSmsSent;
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
      if (
        payload.AnsweredBy === 'machine_start'
        && await handleFreightMachineStart(
          {
            db: this.db,
            logger: this.logger,
            coordinator: this.coordinator,
            ...(this.actorRegistry !== undefined
              ? { actorRegistry: this.actorRegistry }
              : {}),
            ...(this.twilioGateway !== undefined
              ? { twilioGateway: this.twilioGateway }
              : {}),
            ...(this.campaignRepo !== undefined
              ? { campaignRepo: this.campaignRepo }
              : {}),
            ...(this.fromNumber !== undefined
              ? { fromNumber: this.fromNumber }
              : {}),
            ...(this.onVoicemailSmsSent !== undefined
              ? { onSmsSent: this.onVoicemailSmsSent }
              : {}),
          },
          {
            campaignId: context.campaignId,
            targetCallId: context.targetCallId,
          },
          payload.CallSid,
        )
      ) {
        return { accepted: true, duplicate: false, action: 'machine_hangup_sms' };
      }
      const scheduled = await this.scheduleCappedRetry(context, 'VOICEMAIL_LEFT');
      if (!scheduled) {
        await this.updateCallStatus(context, 'FAILED', payload.CallSid);
      }
      return {
        accepted: true,
        duplicate: false,
        action: scheduled ? 'voicemail_retry_scheduled' : 'processed',
      };
    }

    const normalizedStatus = payload.CallStatus.toLowerCase();
    if (RETRYABLE_CALL_STATUSES.has(normalizedStatus)) {
      const scheduled = await this.scheduleCappedRetry(context, 'CALL_DROPPED');
      if (!scheduled) {
        await this.updateCallStatus(context, 'FAILED', payload.CallSid);
      }
      return {
        accepted: true,
        duplicate: false,
        action: scheduled ? 'retry_scheduled' : 'processed',
      };
    }

    const status = callStatusForTwilio(normalizedStatus);
    if (status !== undefined) {
      await this.updateCallStatus(context, status, payload.CallSid);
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

    const jitter = this.random();
    if (!Number.isFinite(jitter) || jitter < 0 || jitter >= 1) {
      throw new Error('Retry random source must return a number in [0, 1)');
    }
    const delayMs =
      this.baseBackoffMs *
      Math.pow(2, Math.max(0, context.attemptCount - 1)) *
      (0.5 + jitter);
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

  private async updateCallStatus(
    context: CallWebhookContext,
    status: CallStatus,
    callSid: string,
  ): Promise<void> {
    if (context.campaignId.length === 0 || context.targetCallId.length === 0) {
      return;
    }
    await this.coordinator.updateCallCheckpointStatus(
      context.campaignId,
      context.targetCallId,
      status,
      callSid,
    );
  }
}

function callStatusForTwilio(status: string): CallStatus | undefined {
  switch (status) {
    case 'initiated':
    case 'queued':
      return 'DIALING';
    case 'ringing':
      return 'RINGING';
    case 'in-progress':
      return 'IN_PROGRESS';
    case 'completed':
      return 'COMPLETED';
    case 'busy':
    case 'no-answer':
    case 'failed':
    case 'canceled':
      return 'FAILED';
    default:
      return undefined;
  }
}
