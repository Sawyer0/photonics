import {
  CallCheckpointSchema,
  SharedBlackboardSchema,
  type CallCheckpoint,
  type CoordinatorEvent,
} from "@swarm-voice/contracts";
import { isoAfterSeconds, toUtcIso } from "../../infra/clock.js";
import { InvalidTransitionError } from "../../infra/errors.js";
import type { RemoteHoldCoordinatorDeps, RemoteHoldResult } from "./remote-hold-coordinator.js";

/**
 * Handles a remote-hold deadline. While attempts remain the checkpoint stays
 * on hold and a hydrated callback is scheduled after a short retry delay;
 * otherwise the call becomes terminal FAILED with no further callback.
 */
export async function expireRemoteHoldOnTimeout(
  deps: RemoteHoldCoordinatorDeps,
  campaignId: string,
  targetCallId: string,
): Promise<RemoteHoldResult> {
  const result = await deps.commandProcessor.execute(
    {
      campaignId,
      commandType: "EXPIRE_REMOTE_HOLD",
      input: { campaignId, targetCallId },
    },
    async () => {
      const nowIso = toUtcIso(deps.clock.nowMs());
      let expiredEvent: CoordinatorEvent | null = null;
      const blackboard = await deps.db.transaction(async (tx) => {
        const campaignRow = await deps.campaignStateStore.requireCampaignRow(
          tx,
          campaignId,
        );
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(campaignRow.blackboard_json),
        );
        const row = await deps.checkpointRepo.findById(tx, targetCallId);
        if (row === null) {
          throw new InvalidTransitionError(
            `Unknown target_call_id ${targetCallId} for campaign ${campaignId}`,
          );
        }
        const checkpoint = CallCheckpointSchema.parse(
          JSON.parse(row.checkpoint_json),
        );
        if (checkpoint.status !== "ON_REMOTE_HOLD") {
          return currentBlackboard;
        }
        if (checkpoint.attempt_count < deps.maxCallAttempts) {
          // Keep the timeout timer until the retry callback is durably
          // scheduled; a crash or replay re-runs this command instead of
          // stranding the call on hold with no timer.
          return currentBlackboard;
        }
        const nextCheckpoint: CallCheckpoint = {
          ...checkpoint,
          status: "FAILED",
          updated_at: nowIso,
        };
        await deps.checkpointRepo.upsert(tx, {
          ...row,
          status: "FAILED",
          checkpoint_json: JSON.stringify(nextCheckpoint),
          updated_at: nowIso,
        });
        const seq = await deps.campaignEventStore.nextSeq(tx, campaignId);
        expiredEvent = {
          type: "CALL_CHECKPOINTED",
          campaign_id: campaignId,
          target_call_id: targetCallId,
          status: "FAILED",
          resume_anchor: nextCheckpoint.resume_anchor,
          occurred_at: nowIso,
        };
        await deps.campaignEventStore.append(tx, campaignId, seq, expiredEvent);
        return currentBlackboard;
      });
      if (expiredEvent !== null) {
        deps.eventBus.publish(expiredEvent);
      }
      return { blackboard };
    },
  );
  const checkpointRow = await deps.checkpointRepo.findById(
    deps.db,
    targetCallId,
  );
  const checkpoint =
    checkpointRow === null
      ? null
      : CallCheckpointSchema.parse(JSON.parse(checkpointRow.checkpoint_json));
  if (
    checkpoint !== null &&
    checkpoint.status === "ON_REMOTE_HOLD" &&
    checkpoint.attempt_count < deps.maxCallAttempts
  ) {
    const delaySec = deps.retryBaseSec ?? 60;
    await deps.scheduleCallback({
      campaignId,
      targetCallId,
      fireAtIso: isoAfterSeconds(deps.clock, delaySec),
      reason: "REMOTE_HOLD_TIMEOUT",
      ...(checkpoint.resume_anchor !== null
        ? { resumeAnchor: checkpoint.resume_anchor }
        : {}),
    });
  }
  return result;
}
