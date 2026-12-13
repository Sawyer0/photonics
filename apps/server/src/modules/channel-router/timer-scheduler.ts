import { z } from 'zod';
import { toUtcIso, type Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { ScheduledTimerRow, TimerRepo } from '../../infra/db/repositories/timer.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { SwarmCoordinator } from '../coordinator/swarm-coordinator.js';
import type { HitlEscalatorService } from '../hitl-escalator/hitl-escalator.service.js';

export interface TimerSchedulerOptions {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly timerRepo: TimerRepo;
  readonly coordinator: SwarmCoordinator;
  readonly hitlEscalator: HitlEscalatorService;
  readonly logger: Logger;
  readonly pollIntervalMs?: number;
  readonly batchLimit?: number;
  readonly claimLeaseMs?: number;
  readonly onCallbackDue: (timer: ScheduledTimerRow) => Promise<void>;
  readonly onHitlRingTimeout?: (timer: ScheduledTimerRow) => Promise<void>;
}
const DEFAULT_CLAIM_LEASE_MS = 30_000;

const TimerPayloadSchema = z.object({ lease_token: z.string().min(1).optional() });

function leaseTokenFromPayload(payloadJson: string): string | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(payloadJson);
  } catch {
    return undefined;
  }
  const parsed = TimerPayloadSchema.safeParse(raw);
  return parsed.success ? parsed.data.lease_token : undefined;
}

export class TimerScheduler {
  private readonly db: DbClient;
  private readonly clock: Clock;
  private readonly timerRepo: TimerRepo;
  private readonly coordinator: SwarmCoordinator;
  private readonly hitlEscalator: HitlEscalatorService;
  private readonly logger: Logger;
  private readonly pollIntervalMs: number;
  private readonly batchLimit: number;
  private readonly claimLeaseMs: number;
  private readonly onCallbackDue: (timer: ScheduledTimerRow) => Promise<void>;
  private readonly onHitlRingTimeout:
    | ((timer: ScheduledTimerRow) => Promise<void>)
    | undefined;
  private intervalHandle: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  public constructor(options: TimerSchedulerOptions) {
    this.db = options.db;
    this.clock = options.clock;
    this.timerRepo = options.timerRepo;
    this.coordinator = options.coordinator;
    this.hitlEscalator = options.hitlEscalator;
    this.logger = options.logger;
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.batchLimit = options.batchLimit ?? 20;
    this.claimLeaseMs = options.claimLeaseMs ?? DEFAULT_CLAIM_LEASE_MS;
    this.onCallbackDue = options.onCallbackDue;
    this.onHitlRingTimeout = options.onHitlRingTimeout;
  }

  public start(): void {
    if (this.intervalHandle !== null) {
      return;
    }
    this.intervalHandle = setInterval(() => {
      void this.tick().catch((err: unknown) => {
        this.logger.error(
          { err, event: 'timer_scheduler_tick_failed' },
          'Timer scheduler tick failed',
        );
      });
    }, this.pollIntervalMs);
  }

  public stop(): void {
    if (this.intervalHandle !== null) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
  }

  public async tick(): Promise<number> {
    if (this.ticking) {
      return 0;
    }
    this.ticking = true;
    try {
      const nowMs = this.clock.nowMs();
      const nowIso = toUtcIso(nowMs);
      const claimExpiresAtIso = toUtcIso(nowMs + this.claimLeaseMs);
      const claimed = await this.timerRepo.claimDueTimers(
        this.db,
        nowIso,
        claimExpiresAtIso,
        this.batchLimit,
      );
      for (const timer of claimed) {
        const claimToken = timer.claim_token ?? undefined;
        try {
          await this.dispatchTimer(timer);
          const fired = await this.db.transaction(async (tx) => {
            return this.timerRepo.markFired(tx, timer.timer_id, claimToken);
          });
          if (!fired) {
            this.logger.warn(
              {
                event: 'timer_claim_lost_before_mark_fired',
                timer_id: timer.timer_id,
              },
              'Timer claim was superseded before markFired',
            );
          }
        } catch (err: unknown) {
          await this.db.transaction(async (tx) => {
            await this.timerRepo.releaseClaim(tx, timer.timer_id, claimToken);
          });
          this.logger.error(
            { err, event: 'scheduled_timer_dispatch_failed', timer_id: timer.timer_id },
            'Scheduled timer dispatch failed; timer returned to pending state',
          );
          throw err;
        }
      }
      return claimed.length;
    } finally {
      this.ticking = false;
    }
  }

  private async dispatchTimer(timer: ScheduledTimerRow): Promise<void> {
    switch (timer.timer_type) {
      case 'COMMIT_LEASE_EXPIRE': {
        const leaseToken = leaseTokenFromPayload(timer.payload_json)
          ?? timer.timer_id.split(':')[2]
          ?? '';
        await this.coordinator.expireCommitLease(
          timer.campaign_id,
          timer.target_call_id ?? 'unknown',
          leaseToken,
        );
        return;
      }
      case 'LOCK_EXPIRE': {
        await this.coordinator.expireCommitLease(
          timer.campaign_id,
          timer.target_call_id ?? 'unknown',
          leaseTokenFromPayload(timer.payload_json) ?? '',
        );
        return;
      }
      case 'REMOTE_HOLD_TIMEOUT':
        await this.coordinator.expireRemoteHold(
          timer.campaign_id,
          timer.target_call_id ?? 'unknown',
        );
        return;
      case 'CALLBACK_DUE':
        await this.onCallbackDue(timer);
        return;
      case 'FAN_IN_BARRIER':
        await this.coordinator.handleFanInBarrier(timer.campaign_id);
        return;
      case 'HITL_RING_TIMEOUT': {
        const timedOut = await this.hitlEscalator.checkRingTimeout(
          timer.campaign_id,
        );
        if (timedOut && this.onHitlRingTimeout !== undefined) {
          await this.onHitlRingTimeout(timer);
        }
        return;
      }
      case 'CAMPAIGN_EXPIRE':
        await this.coordinator.cancelCampaign(timer.campaign_id, 'CAMPAIGN_EXPIRE');
        return;
      default:
        this.logger.warn(
          {
            event: 'unknown_timer_type',
            timer_id: timer.timer_id,
            timer_type: timer.timer_type,
          },
          'Ignoring unknown scheduled timer type',
        );
    }
  }
}
