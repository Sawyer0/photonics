import type { SharedBlackboard } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { Logger } from '../../infra/logger.js';
import type { CoordinatorPort } from './tool-executor.js';

/** Active-confirmation cadence for a held commit lease. */
export const COMMIT_LEASE_HEARTBEAT_MS = 20_000;

export interface CommitLeaseHeartbeatDeps {
  readonly clock: Clock;
  readonly coordinator: CoordinatorPort;
  readonly logger: Logger;
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly getBlackboard: () => SharedBlackboard;
  readonly setBlackboard: (next: SharedBlackboard) => void;
}

/**
 * Renews a held commit lease every 20 seconds while this call owns the lock,
 * instead of waiting for the LLM to remember to call renew_commit_lock.
 */
export class CommitLeaseHeartbeat {
  private readonly deps: CommitLeaseHeartbeatDeps;
  private nextRenewalMs: number | undefined;

  public constructor(deps: CommitLeaseHeartbeatDeps) {
    this.deps = deps;
  }

  public tick(): void {
    const lock = this.deps.getBlackboard().lock_state;
    const leaseToken = lock.lease_token;
    const holdsLease =
      lock.status === 'LOCKED'
      && lock.holder_call_id === this.deps.targetCallId
      && leaseToken !== undefined;
    if (!holdsLease) {
      this.nextRenewalMs = undefined;
      return;
    }
    const nowMs = this.deps.clock.nowMs();
    if (this.nextRenewalMs === undefined) {
      this.nextRenewalMs = nowMs + COMMIT_LEASE_HEARTBEAT_MS;
      return;
    }
    if (nowMs < this.nextRenewalMs) {
      return;
    }
    this.nextRenewalMs = nowMs + COMMIT_LEASE_HEARTBEAT_MS;
    void this.renew(leaseToken);
  }

  private async renew(leaseToken: string): Promise<void> {
    try {
      const result = await this.deps.coordinator.renewCommitLock({
        campaignId: this.deps.campaignId,
        targetCallId: this.deps.targetCallId,
        leaseToken,
      });
      this.deps.setBlackboard(result.blackboard);
      if (!result.renewed) {
        this.deps.logger.info(
          {
            campaign_id: this.deps.campaignId,
            target_call_id: this.deps.targetCallId,
            event: 'commit_lease_heartbeat_rejected',
          },
          'Commit lease heartbeat renewal was rejected',
        );
      }
    } catch (error: unknown) {
      this.deps.logger.warn(
        {
          campaign_id: this.deps.campaignId,
          target_call_id: this.deps.targetCallId,
          event: 'commit_lease_heartbeat_failed',
          err: error,
        },
        'Commit lease heartbeat renewal failed',
      );
    }
  }
}
