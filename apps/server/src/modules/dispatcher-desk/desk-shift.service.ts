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
import type { UserEndpointRepo } from "../../infra/db/repositories/user-endpoint.repo.js";
import type { Logger } from "../../infra/logger.js";
import { resolveOnShiftDispatcher } from "./on-shift-resolver.js";

export interface DeskShiftServiceDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly dispatcherRepo: DispatcherRepo;
  readonly queueRepo: EscalationQueueRepo;
  readonly userEndpointRepo: UserEndpointRepo;
  readonly logger: Logger;
}

export interface ShiftSwapResult {
  readonly dispatcher: DispatcherRecord;
  /** Open items handed to the next on-shift dispatcher by this swap. */
  readonly retargetedItems: number;
  readonly nextDispatcherId: string | null;
}

const SHIFT_WINDOW_MS = 12 * 60 * 60 * 1000;

/**
 * Shift state changes are also queue surgery: leaving the desk releases every
 * claim it held and re-targets the open queue, exactly once per swap.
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
        // Nothing changed: do not write a new window or count anything.
        return { dispatcher, retargetedItems: 0, nextDispatcherId: null };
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
        // Clear the slot even when no queue item was claimed: otherwise a
        // dispatcher keeps a phantom active call after leaving the desk.
        if (dispatcher.active_call_id !== null) {
          await this.deps.dispatcherRepo.releaseActiveCall(tx, {
            dispatcherId,
            callId: dispatcher.active_call_id,
            nowIso,
          });
        }
      }

      const resolution = await resolveOnShiftDispatcher(
        tx,
        {
          dispatcherRepo: this.deps.dispatcherRepo,
          userEndpointRepo: this.deps.userEndpointRepo,
        },
        { nowIso, excludeDispatcherIds: [dispatcherId] },
      );
      const nextDispatcherId =
        resolution.kind === "DISPATCHER" ? resolution.dispatcher.id : null;
      // Only open items that actually have a new target are re-targeted, and
      // the count comes from the conditional update itself.
      const retargetedItems =
        state !== "ON_SHIFT" && nextDispatcherId !== null
          ? await this.deps.queueRepo.retargetOpenItems(tx, {
              dispatcherId: nextDispatcherId,
              nowIso,
            })
          : 0;
      this.deps.logger.info(
        {
          event: "desk_shift_swapped",
          dispatcher_id: dispatcherId,
          state,
          retargeted_items: retargetedItems,
          next_dispatcher_id: nextDispatcherId,
        },
        "Dispatcher shift changed and queued items re-targeted",
      );
      return { dispatcher, retargetedItems, nextDispatcherId };
    });
  }
}
