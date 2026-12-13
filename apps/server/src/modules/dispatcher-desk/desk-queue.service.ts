import type { EscalationQueueItem } from "@swarm-voice/contracts";
import type { Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import { InvalidTransitionError } from "../../infra/errors.js";
import type { DriverRepo } from "../../infra/db/repositories/driver.repo.js";
import type { DispatcherRepo } from "../../infra/db/repositories/dispatcher.repo.js";
import type {
  EscalationQueueRepo,
  QueueRecord,
} from "../../infra/db/repositories/escalation-queue.repo.js";
import type { Logger } from "../../infra/logger.js";
import { severityForReason } from "./escalation-severity.js";
import {
  releaseQueueTake,
  takeQueueItem,
  type DeskTakeResult,
} from "./desk-take.js";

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
  readonly campaignId?: string | null;
  readonly loadId: string | null;
  readonly driverId: string | null;
  readonly reason: string;
  readonly summary: string | null;
}

export interface DeskQueueSnapshot {
  readonly items: readonly EscalationQueueItem[];
  readonly averageHandleSeconds: number;
}

/** One strict parse for wait, handle time, and anything else time-shaped. */
function arrivalMs(arrivedAt: string): number {
  const parsed = Date.parse(arrivedAt);
  if (Number.isNaN(parsed)) {
    throw new InvalidTransitionError("Queue item has an unparseable arrival time", {
      arrived_at: arrivedAt,
    });
  }
  return parsed;
}

/**
 * Admittance, ranking, and lifecycle for the shared desk queue. Ordering is
 * always the query (severity then arrival), never a stored position.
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
        ...(input.campaignId !== undefined ? { campaignId: input.campaignId } : {}),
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
      // One roster read instead of a lookup per queue row.
      const drivers = await this.deps.driverRepo.listAll(tx);
      const driverNames = new Map(
        drivers.map((driver) => [driver.id, driver.display_name]),
      );
      const items: EscalationQueueItem[] = [];
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index];
        if (row === undefined) {
          continue;
        }
        items.push({
          id: row.id,
          call_id: row.call_id,
          load_id: row.load_id,
          driver_id: row.driver_id,
          driver_name:
            row.driver_id === null
              ? null
              : (driverNames.get(row.driver_id) ?? null),
          reason: row.reason,
          summary: row.summary,
          severity: row.severity,
          state: row.state,
          arrived_at: row.arrived_at,
          claimed_by: row.claimed_by,
          claimed_at: row.claimed_at,
          timeout_count: row.timeout_count,
          wait_seconds: Math.max(
            0,
            Math.floor((nowMs - arrivalMs(row.arrived_at)) / 1000),
          ),
          position: index + 1,
        });
      }
      return {
        items,
        averageHandleSeconds: average ?? DEFAULT_AVERAGE_HANDLE_SECONDS,
      };
    });
  }

  public takeItem(itemId: string, dispatcherId: string): Promise<DeskTakeResult> {
    return takeQueueItem(this.deps, itemId, dispatcherId);
  }

  public releaseTake(itemId: string): Promise<boolean> {
    return releaseQueueTake(this.deps, itemId);
  }

  /** The open item for a driver call, used when a handoff is answered. */
  public async findOpenByCallId(callId: string): Promise<QueueRecord | null> {
    return this.deps.db.transaction((tx) =>
      this.deps.queueRepo.findLatestOpenByCallId(tx, callId),
    );
  }

  /**
   * Closes an item and frees its dispatcher. Without the active-call release a
   * dispatcher could never take the next call after closing this one.
   */
  public async closeItem(itemId: string): Promise<boolean> {
    const nowMs = this.deps.clock.nowMs();
    const nowIso = this.deps.clock.now().toISOString();
    return this.deps.db.transaction(async (tx) => {
      const item = await this.deps.queueRepo.findById(tx, itemId);
      if (item === null || item.state === "CLOSED") {
        return false;
      }
      const handledSeconds = Math.max(
        0,
        Math.floor((nowMs - arrivalMs(item.arrived_at)) / 1000),
      );
      const closed = await this.deps.queueRepo.close(tx, {
        itemId,
        nowIso,
        handledSeconds,
      });
      if (!closed) {
        throw new InvalidTransitionError("Queue item could not be closed", {
          item_id: itemId,
        });
      }
      if (item.claimed_by !== null) {
        await this.deps.dispatcherRepo.releaseActiveCall(tx, {
          dispatcherId: item.claimed_by,
          callId: item.call_id,
          nowIso,
        });
      }
      return true;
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
