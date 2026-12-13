import type { Clock } from "../../infra/clock.js";
import type { DbClient, DbTransaction } from "../../infra/db/client.js";
import type { DriverRepo } from "../../infra/db/repositories/driver.repo.js";
import type { DispatcherRepo } from "../../infra/db/repositories/dispatcher.repo.js";
import type {
  EscalationQueueRepo,
  QueueRecord,
} from "../../infra/db/repositories/escalation-queue.repo.js";
import type { UserEndpointRepo } from "../../infra/db/repositories/user-endpoint.repo.js";
import type { Logger } from "../../infra/logger.js";
import {
  resolveOnShiftDispatcher,
  type DeskDialEndpoint,
  type OnShiftResolution,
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

interface PreparedTimeout {
  readonly itemId: string;
  readonly resolution: OnShiftResolution;
}

/**
 * An unanswered dial is an outcome, not a lost item: keep the arrival time,
 * mark the timeout, release the claim, and ring the next on-shift dispatcher.
 */
export class DeskTimeoutRecovery {
  private readonly deps: DeskTimeoutRecoveryDeps;

  public constructor(deps: DeskTimeoutRecoveryDeps) {
    this.deps = deps;
  }

  /** Timeout driven by a queue item id (desk surface). */
  public handleTimeout(itemId: string): Promise<DeskTimeoutResult> {
    return this.run((tx) => this.deps.queueRepo.findById(tx, itemId));
  }

  /** Timeout driven by the driver's call id (Twilio handoff path). */
  public handleTimeoutForCall(callId: string): Promise<DeskTimeoutResult> {
    return this.run((tx) => this.deps.queueRepo.findLatestOpenByCallId(tx, callId));
  }

  private async run(
    load: (tx: DbTransaction) => Promise<QueueRecord | null>,
  ): Promise<DeskTimeoutResult> {
    const nowIso = this.deps.clock.now().toISOString();
    const prepared = await this.deps.db.transaction(async (tx) =>
      this.recoverItem(tx, await load(tx), nowIso),
    );
    if (prepared === null) {
      return { requeued: false, nextDispatcherId: null };
    }
    const resolution = prepared.resolution;
    const nextDispatcherId =
      resolution.kind === "DISPATCHER" ? resolution.dispatcher.id : null;
    if (resolution.kind === "DISPATCHER" && this.deps.dialer !== undefined) {
      await this.deps.dialer.dial({
        itemId: prepared.itemId,
        dispatcherId: resolution.dispatcher.id,
        endpoint: resolution.endpoint,
      });
    }
    this.deps.logger.warn(
      {
        event: "handoff_ring_timeout",
        item_id: prepared.itemId,
        next_dispatcher_id: nextDispatcherId,
      },
      "Desk dial timed out; requeued and rang the next dispatcher",
    );
    return { requeued: true, nextDispatcherId };
  }

  private async recoverItem(
    tx: DbTransaction,
    item: QueueRecord | null,
    nowIso: string,
  ): Promise<PreparedTimeout | null> {
    if (item === null) {
      return null;
    }
    const timedOutDispatcherId = item.claimed_by;
    if (item.state === "CLAIMED" && item.claimed_by !== null) {
      const requeued = await this.deps.queueRepo.timeoutRequeue(tx, {
        itemId: item.id,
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
    } else if (item.state === "QUEUED") {
      const marked = await this.deps.queueRepo.markQueuedTimeout(tx, {
        itemId: item.id,
        nowIso,
      });
      if (!marked) {
        return null;
      }
    } else {
      return null;
    }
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
        excludeDispatcherIds:
          timedOutDispatcherId === null ? [] : [timedOutDispatcherId],
        ...(lane !== null && lane !== undefined ? { lane } : {}),
      },
    );
    return { itemId: item.id, resolution };
  }
}
