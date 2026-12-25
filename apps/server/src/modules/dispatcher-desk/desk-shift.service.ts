import { randomUUID } from "node:crypto";
import type { DispatcherShiftState } from "@swarm-voice/contracts";
import type { Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import { InvalidTransitionError } from "../../infra/errors.js";
import type {
  DispatcherRecord,
  DispatcherRepo,
} from "../../infra/db/repositories/dispatcher.repo.js";
import type { EscalationQueueRepo } from "../../infra/db/repositories/escalation-queue.repo.js";
import type { Logger } from "../../infra/logger.js";

export interface DeskShiftServiceDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly dispatcherRepo: DispatcherRepo;
  readonly queueRepo: EscalationQueueRepo;
  readonly logger: Logger;
}

export interface ShiftSwapResult {
  readonly dispatcher: DispatcherRecord;
}

const SHIFT_WINDOW_MS = 12 * 60 * 60 * 1000;

/**
 * Shift state changes are also queue surgery: leaving the desk releases every
 * claim it held. Queued items stay queued for any on-shift dispatcher to join.
 */
export class DeskShiftService {
  private readonly deps: DeskShiftServiceDeps;

  public constructor(deps: DeskShiftServiceDeps) {
    this.deps = deps;
  }

  public async setShiftState(
    dispatcherId: string,
    state: DispatcherShiftState,
  ): Promise<ShiftSwapResult> {
    const nowMs = this.deps.clock.nowMs();
    const nowIso = this.deps.clock.now().toISOString();
    return this.deps.db.transaction(async (tx) => {
      const dispatcher = await this.deps.dispatcherRepo.findById(tx, dispatcherId);
      if (dispatcher === null) {
        throw new InvalidTransitionError("Dispatcher not found", {
          dispatcher_id: dispatcherId,
        });
      }
      const current = await this.deps.dispatcherRepo.findCurrentShift(
        tx,
        dispatcherId,
        nowIso,
      );
      if (current?.state === state) {
        return { dispatcher };
      }
      await this.deps.dispatcherRepo.setShiftState(tx, {
        dispatcherId,
        state,
        nowIso,
        windowEndIso: new Date(nowMs + SHIFT_WINDOW_MS).toISOString(),
        newShiftId: `shift_${randomUUID()}`,
      });

      if (state !== "ON_SHIFT") {
        const claimed = await this.deps.queueRepo.listClaimedBy(tx, dispatcherId);
        for (const item of claimed) {
          await this.deps.queueRepo.release(tx, {
            itemId: item.id,
            dispatcherId,
            nowIso,
          });
        }
        if (dispatcher.active_call_id !== null) {
          await this.deps.dispatcherRepo.releaseActiveCall(tx, {
            dispatcherId,
            callId: dispatcher.active_call_id,
            nowIso,
          });
        }
      }

      this.deps.logger.info(
        {
          event: "desk_shift_changed",
          dispatcher_id: dispatcherId,
          state,
        },
        "Dispatcher shift changed",
      );
      const updated = await this.deps.dispatcherRepo.findById(tx, dispatcherId);
      return { dispatcher: updated ?? dispatcher };
    });
  }
}
