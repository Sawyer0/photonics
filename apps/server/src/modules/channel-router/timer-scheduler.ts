import type { Clock } from '../../infra/clock.js';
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
  readonly onCallbackDue?: (timer: ScheduledTimerRow) => Promise<void>;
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
  private readonly onCallbackDue: ((timer: ScheduledTimerRow) => Promise<void>) | undefined;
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
    this.onCallbackDue = options.onCallbackDue;
  }

  public start(): void {
    if (this.intervalHandle !== null) {
      return;
    }
    this.intervalHandle = setInterval(() => {
      void this.tick();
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
      const nowIso = this.clock.now().toISOString();
      const claimed = await this.timerRepo.claimDueTimers(this.db, nowIso, this.batchLimit);
      for (const timer of claimed) {
        await this.dispatchTimer(timer);
        await this.db.transaction(async (tx) => {
          await this.timerRepo.markFired(tx, timer.timer_id);
        });
      }
      return claimed.length;
    } finally {
      this.ticking = false;
    }
  }

  private async dispatchTimer(timer: ScheduledTimerRow): Promise<void> {
    switch (timer.timer_type) {
      case 'COMMIT_LEASE_EXPIRE': {
        const leaseToken = timer.timer_id.split(':')[2] ?? '';
        await this.coordinator.expireCommitLease(
          timer.campaign_id,
          timer.target_call_id ?? 'unknown',
          leaseToken,
        );
        return;
      }
      case 'CALLBACK_DUE':
        if (this.onCallbackDue !== undefined) {
          await this.onCallbackDue(timer);
        }
        return;
      case 'FAN_IN_BARRIER':
        await this.coordinator.handleFanInBarrier(timer.campaign_id);
        return;
      case 'HITL_RING_TIMEOUT':
        await this.hitlEscalator.checkRingTimeout(timer.campaign_id);
        return;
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
