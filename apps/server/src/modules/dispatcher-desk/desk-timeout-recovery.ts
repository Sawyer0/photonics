import type { Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import type { DriverRepo } from "../../infra/db/repositories/driver.repo.js";
import type { DispatcherRepo } from "../../infra/db/repositories/dispatcher.repo.js";
import type { EscalationQueueRepo } from "../../infra/db/repositories/escalation-queue.repo.js";
import type { UserEndpointRepo } from "../../infra/db/repositories/user-endpoint.repo.js";
import type { Logger } from "../../infra/logger.js";
import {
  resolveOnShiftDispatcher,
  type DeskDialEndpoint,
} from "./on-shift-resolver.js";

export interface DeskDialer {
  dial(input: {
    readonly itemId: string;
    readonly dispatcherId: string;
    readonly endpoint: DeskDialEndpoint;
  }): Promise<void>;
}

export interface DeskTimeoutRecoveryDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly queueRepo: EscalationQueueRepo;
  readonly dispatcherRepo: DispatcherRepo;
  readonly driverRepo: DriverRepo;
  readonly userEndpointRepo: UserEndpointRepo;
  readonly logger: Logger;
  readonly dialer?: DeskDialer;
}

export interface DeskTimeoutResult {
  readonly requeued: boolean;
  readonly nextDispatcherId: string | null;
}

/**
 * An unanswered dial is an outcome, not a lost item: release the claim, keep
 * the arrival time, mark the timeout, and ring the next on-shift dispatcher.
 */
export class DeskTimeoutRecovery {
  private readonly deps: DeskTimeoutRecoveryDeps;

  public constructor(deps: DeskTimeoutRecoveryDeps) {
    this.deps = deps;
  }

  public async handleTimeout(itemId: string): Promise<DeskTimeoutResult> {
    const nowIso = this.deps.clock.now().toISOString();
    const prepared = await this.deps.db.transaction(async (tx) => {
      const item = await this.deps.queueRepo.findById(tx, itemId);
      if (item === null || item.state !== "CLAIMED" || item.claimed_by === null) {
        return null;
      }
      const requeued = await this.deps.queueRepo.timeoutRequeue(tx, {
        itemId,
        nowIso,
      });
      if (!requeued) {
        return null;
      }
      await this.deps.dispatcherRepo.releaseActiveCall(tx, {
        dispatcherId: item.claimed_by,
        callId: item.call_id,
        nowIso,
      });
      const driver =
        item.driver_id === null
          ? null
          : await this.deps.driverRepo.findById(tx, item.driver_id);
      const lane = driver?.lane;
      const resolution = await resolveOnShiftDispatcher(
        tx,
        {
          dispatcherRepo: this.deps.dispatcherRepo,
          userEndpointRepo: this.deps.userEndpointRepo,
        },
        {
          nowIso,
          excludeDispatcherIds: [item.claimed_by],
          ...(lane !== null && lane !== undefined ? { lane } : {}),
        },
      );
      return { resolution };
    });

    if (prepared === null) {
      return { requeued: false, nextDispatcherId: null };
    }
    const resolution = prepared.resolution;
    const nextDispatcherId =
      resolution.kind === "DISPATCHER" ? resolution.dispatcher.id : null;
    if (resolution.kind === "DISPATCHER" && this.deps.dialer !== undefined) {
      await this.deps.dialer.dial({
        itemId,
        dispatcherId: resolution.dispatcher.id,
        endpoint: resolution.endpoint,
      });
    }
    this.deps.logger.warn(
      {
        event: "handoff_ring_timeout",
        item_id: itemId,
        next_dispatcher_id: nextDispatcherId,
      },
      "Desk dial timed out; requeued and rang the next dispatcher",
    );
    return { requeued: true, nextDispatcherId };
  }
}
