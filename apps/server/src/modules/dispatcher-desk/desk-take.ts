import type { Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import { InvalidTransitionError, LockConflictError } from "../../infra/errors.js";
import type {
  DispatcherRecord,
  DispatcherRepo,
} from "../../infra/db/repositories/dispatcher.repo.js";
import type {
  EscalationQueueRepo,
  QueueRecord,
} from "../../infra/db/repositories/escalation-queue.repo.js";

export interface DeskTakeDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly queueRepo: EscalationQueueRepo;
  readonly dispatcherRepo: DispatcherRepo;
}

export interface DeskTakeResult {
  readonly item: QueueRecord;
  readonly dispatcher: DispatcherRecord;
}

/**
 * Take a queue item for a dispatcher. The active-call slot is a conditional
 * update, so a second take fails with a typed error instead of stacking.
 */
export async function takeQueueItem(
  deps: DeskTakeDeps,
  itemId: string,
  dispatcherId: string,
): Promise<DeskTakeResult> {
  const nowIso = deps.clock.now().toISOString();
  return deps.db.transaction(async (tx) => {
    const item = await deps.queueRepo.findById(tx, itemId);
    if (item === null || item.state !== "QUEUED") {
      throw new InvalidTransitionError("Queue item is not available to take", {
        item_id: itemId,
      });
    }
    const dispatcher = await deps.dispatcherRepo.findById(tx, dispatcherId);
    if (dispatcher === null) {
      throw new InvalidTransitionError("Dispatcher not found", {
        dispatcher_id: dispatcherId,
      });
    }
    const activeWon = await deps.dispatcherRepo.claimActiveCall(tx, {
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
    const claimed = await deps.queueRepo.claim(tx, {
      itemId,
      dispatcherId,
      nowIso,
    });
    if (!claimed) {
      throw new InvalidTransitionError("Queue item was taken by someone else", {
        item_id: itemId,
      });
    }
    const updated = await deps.queueRepo.findById(tx, itemId);
    const claimedDispatcher = await deps.dispatcherRepo.findById(tx, dispatcherId);
    if (updated === null || claimedDispatcher === null) {
      throw new InvalidTransitionError("Take vanished after commit", {
        item_id: itemId,
        dispatcher_id: dispatcherId,
      });
    }
    return { item: updated, dispatcher: claimedDispatcher };
  });
}

/** Ends a take: the queue claim goes back and the active-call slot clears. */
export async function releaseQueueTake(
  deps: DeskTakeDeps,
  itemId: string,
): Promise<boolean> {
  const nowIso = deps.clock.now().toISOString();
  return deps.db.transaction(async (tx) => {
    const item = await deps.queueRepo.findById(tx, itemId);
    if (item === null || item.claimed_by === null) {
      return false;
    }
    await deps.queueRepo.release(tx, {
      itemId,
      dispatcherId: item.claimed_by,
      nowIso,
    });
    await deps.dispatcherRepo.releaseActiveCall(tx, {
      dispatcherId: item.claimed_by,
      callId: item.call_id,
      nowIso,
    });
    return true;
  });
}
