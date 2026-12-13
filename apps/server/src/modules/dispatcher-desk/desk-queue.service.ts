import type { EscalationQueueItem } from "@swarm-voice/contracts";
import type { Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import { InvalidTransitionError, LockConflictError } from "../../infra/errors.js";
import type { DriverRepo } from "../../infra/db/repositories/driver.repo.js";
import type {
  DispatcherRecord,
  DispatcherRepo,
} from "../../infra/db/repositories/dispatcher.repo.js";
import type {
  EscalationQueueRepo,
  QueueRecord,
} from "../../infra/db/repositories/escalation-queue.repo.js";
import type { Logger } from "../../infra/logger.js";
import { severityForReason } from "./escalation-severity.js";

/** Four minutes is the wait estimate with no closed history. */
export const DEFAULT_AVERAGE_HANDLE_SECONDS = 240;

export interface DeskQueueServiceDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly queueRepo: EscalationQueueRepo;
  readonly dispatcherRepo: DispatcherRepo;
  readonly driverRepo: DriverRepo;
  readonly logger: Logger;
}

export interface AdmitEscalationInput {
  readonly id: string;
  readonly callId: string;
  readonly loadId: string | null;
  readonly driverId: string | null;
  readonly reason: string;
  readonly summary: string | null;
}

export interface DeskQueueSnapshot {
  readonly items: readonly EscalationQueueItem[];
  readonly averageHandleSeconds: number;
}

function waitSeconds(arrivedAt: string, nowMs: number): number {
  const arrivedMs = Date.parse(arrivedAt);
  if (Number.isNaN(arrivedMs)) {
    throw new InvalidTransitionError("Queue item has an unparseable arrival time", {
      arrived_at: arrivedAt,
    });
  }
  return Math.max(0, Math.floor((nowMs - arrivedMs) / 1000));
}

/**
 * Admittance, ranking, and claim discipline for the shared desk queue. Ordering
 * is always the query (severity then arrival), never a stored position.
 */
export class DeskQueueService {
  private readonly deps: DeskQueueServiceDeps;

  public constructor(deps: DeskQueueServiceDeps) {
    this.deps = deps;
  }

  /** Idempotent: an already admitted escalation keeps its original arrival. */
  public async admit(input: AdmitEscalationInput): Promise<QueueRecord> {
    const nowIso = this.deps.clock.now().toISOString();
    const severity = severityForReason(input.reason);
    return this.deps.db.transaction(async (tx) => {
      await this.deps.queueRepo.enqueue(tx, {
        id: input.id,
        callId: input.callId,
        loadId: input.loadId,
        driverId: input.driverId,
        reason: input.reason,
        summary: input.summary,
        severity,
        arrivedAt: nowIso,
        nowIso,
      });
      const item = await this.deps.queueRepo.findById(tx, input.id);
      if (item === null) {
        throw new InvalidTransitionError("Queue item vanished after admission", {
          item_id: input.id,
        });
      }
      this.deps.logger.info(
        { event: "escalation_queued", item_id: item.id, severity: item.severity },
        "Escalation admitted to the desk queue",
      );
      return item;
    });
  }

  /** Open items with position and wait computed at read time. */
  public async listQueue(): Promise<DeskQueueSnapshot> {
    const nowMs = this.deps.clock.nowMs();
    return this.deps.db.transaction(async (tx) => {
      const rows = await this.deps.queueRepo.listOpenOrdered(tx);
      const average = await this.deps.queueRepo.averageHandleSeconds(tx);
      const items: EscalationQueueItem[] = [];
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index];
        if (row === undefined) {
          continue;
        }
        const driver =
          row.driver_id === null
            ? null
            : await this.deps.driverRepo.findById(tx, row.driver_id);
        items.push({
          id: row.id,
          call_id: row.call_id,
          load_id: row.load_id,
          driver_id: row.driver_id,
          driver_name: driver?.display_name ?? null,
          reason: row.reason,
          summary: row.summary,
          severity: row.severity,
          state: row.state,
          arrived_at: row.arrived_at,
          claimed_by: row.claimed_by,
          claimed_at: row.claimed_at,
          timeout_count: row.timeout_count,
          wait_seconds: waitSeconds(row.arrived_at, nowMs),
          position: index + 1,
        });
      }
      return {
        items,
        averageHandleSeconds: average ?? DEFAULT_AVERAGE_HANDLE_SECONDS,
      };
    });
  }

  /** Exactly one claimer wins; a taken item is no longer claimable. */
  public async claimItem(
    itemId: string,
    dispatcherId: string,
  ): Promise<QueueRecord> {
    const nowIso = this.deps.clock.now().toISOString();
    return this.deps.db.transaction(async (tx) => {
      const won = await this.deps.queueRepo.claim(tx, {
        itemId,
        dispatcherId,
        nowIso,
      });
      if (!won) {
        throw new InvalidTransitionError("Queue item is not available to claim", {
          item_id: itemId,
          dispatcher_id: dispatcherId,
        });
      }
      const item = await this.deps.queueRepo.findById(tx, itemId);
      if (item === null) {
        throw new InvalidTransitionError("Queue item vanished after claim", {
          item_id: itemId,
        });
      }
      return item;
    });
  }

  public async releaseItem(
    itemId: string,
    dispatcherId: string,
  ): Promise<boolean> {
    const nowIso = this.deps.clock.now().toISOString();
    return this.deps.db.transaction((tx) =>
      this.deps.queueRepo.release(tx, { itemId, dispatcherId, nowIso }),
    );
  }

  /**
   * Take a queue item for a dispatcher. The active-call slot is a conditional
   * update, so a second take fails with a typed error instead of stacking.
   */
  public async takeItem(
    itemId: string,
    dispatcherId: string,
  ): Promise<{ readonly item: QueueRecord; readonly dispatcher: DispatcherRecord }> {
    const nowIso = this.deps.clock.now().toISOString();
    return this.deps.db.transaction(async (tx) => {
      const item = await this.deps.queueRepo.findById(tx, itemId);
      if (item === null || item.state !== "QUEUED") {
        throw new InvalidTransitionError("Queue item is not available to take", {
          item_id: itemId,
        });
      }
      const dispatcher = await this.deps.dispatcherRepo.findById(tx, dispatcherId);
      if (dispatcher === null) {
        throw new InvalidTransitionError("Dispatcher not found", {
          dispatcher_id: dispatcherId,
        });
      }
      const activeWon = await this.deps.dispatcherRepo.claimActiveCall(tx, {
        dispatcherId,
        callId: item.call_id,
        nowIso,
      });
      if (!activeWon) {
        throw new LockConflictError("Dispatcher already has an active call", {
          dispatcher_id: dispatcherId,
          active_call_id: dispatcher.active_call_id,
        });
      }
      const claimed = await this.deps.queueRepo.claim(tx, {
        itemId,
        dispatcherId,
        nowIso,
      });
      if (!claimed) {
        throw new InvalidTransitionError("Queue item was taken by someone else", {
          item_id: itemId,
        });
      }
      const updated = await this.deps.queueRepo.findById(tx, itemId);
      if (updated === null) {
        throw new InvalidTransitionError("Queue item vanished after take", {
          item_id: itemId,
        });
      }
      const claimedDispatcher = await this.deps.dispatcherRepo.findById(
        tx,
        dispatcherId,
      );
      if (claimedDispatcher === null) {
        throw new InvalidTransitionError("Dispatcher vanished after take", {
          dispatcher_id: dispatcherId,
        });
      }
      return { item: updated, dispatcher: claimedDispatcher };
    });
  }

  /** Ends a take: the queue claim goes back and the active-call slot clears. */
  public async releaseTake(itemId: string): Promise<boolean> {
    const nowIso = this.deps.clock.now().toISOString();
    return this.deps.db.transaction(async (tx) => {
      const item = await this.deps.queueRepo.findById(tx, itemId);
      if (item === null || item.claimed_by === null) {
        return false;
      }
      await this.deps.queueRepo.release(tx, {
        itemId,
        dispatcherId: item.claimed_by,
        nowIso,
      });
      await this.deps.dispatcherRepo.releaseActiveCall(tx, {
        dispatcherId: item.claimed_by,
        callId: item.call_id,
        nowIso,
      });
      return true;
    });
  }

  /** An unanswered dial keeps its place and gains a timeout mark. */
  public async markTimedOut(itemId: string): Promise<boolean> {
    const nowIso = this.deps.clock.now().toISOString();
    return this.deps.db.transaction(async (tx) => {
      const requeued = await this.deps.queueRepo.timeoutRequeue(tx, {
        itemId,
        nowIso,
      });
      if (requeued) {
        this.deps.logger.warn(
          { event: "handoff_ring_timeout", item_id: itemId },
          "Desk dial timed out; item returned to the queue",
        );
      }
      return requeued;
    });
  }

  public async closeItem(itemId: string): Promise<boolean> {
    const nowMs = this.deps.clock.nowMs();
    const nowIso = this.deps.clock.now().toISOString();
    return this.deps.db.transaction(async (tx) => {
      const item = await this.deps.queueRepo.findById(tx, itemId);
      if (item === null) {
        return false;
      }
      const handledSeconds = Math.max(0, Math.floor((nowMs - Date.parse(item.arrived_at)) / 1000));
      return this.deps.queueRepo.close(tx, { itemId, nowIso, handledSeconds });
    });
  }

  /** Stale claims go back to the queue; the count is logged for the operator. */
  public async reapStaleClaims(staleAfterSec: number): Promise<number> {
    const nowMs = this.deps.clock.nowMs();
    const nowIso = this.deps.clock.now().toISOString();
    const claimedBeforeIso = new Date(nowMs - staleAfterSec * 1000).toISOString();
    return this.deps.db.transaction(async (tx) => {
      const count = await this.deps.queueRepo.reapStaleClaims(tx, {
        claimedBeforeIso,
        nowIso,
      });
      if (count > 0) {
        this.deps.logger.warn(
          { event: "desk_claims_reaped", count },
          "Released stale desk claims",
        );
      }
      return count;
    });
  }
}
