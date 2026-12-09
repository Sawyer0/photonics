import { randomUUID } from "node:crypto";
import {
  CallCheckpointSchema,
  SharedBlackboardSchema,
  type CallCheckpoint,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { isoAfterSeconds, toUtcIso } from "../../infra/clock.js";
import { InvalidTransitionError } from "../../infra/errors.js";
import type { CampaignEventStore } from "./campaign-event-store.js";
import type { CampaignStateStore } from "./campaign-state-store.js";
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

const DEFAULT_HOLD_MAX_WAIT_SEC = 180;
const MAX_HOLD_WAIT_SEC = 180;

export interface EnterRemoteHoldParams {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly reason?: string;
  readonly maxWaitSec?: number;
}

export interface RemoteHoldResult {
  readonly blackboard: SharedBlackboard;
}

type RemoteHoldCoordinatorDeps = Pick<
  SwarmCoordinatorDeps,
  "db" | "clock" | "commandProcessor" | "checkpointRepo" | "timerRepo" | "eventBus"
> & {
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignStateStore: CampaignStateStore;
};

const TERMINAL_CALL_STATUSES: readonly CallCheckpoint["status"][] = [
  "COMPLETED",
  "DECLINED",
  "FAILED",
  "ABORTED",
];

export class RemoteHoldCoordinator {
  private readonly deps: RemoteHoldCoordinatorDeps;

  public constructor(deps: RemoteHoldCoordinatorDeps) {
    this.deps = deps;
  }

  public async enterRemoteHold(
    params: EnterRemoteHoldParams,
  ): Promise<RemoteHoldResult> {
    return this.deps.commandProcessor.execute(
      {
        campaignId: params.campaignId,
        commandType: "ENTER_REMOTE_HOLD",
        input: params,
      },
      async () => {
        const nowIso = toUtcIso(this.deps.clock.nowMs());
        const waitSec = Math.min(
          Math.max(params.maxWaitSec ?? DEFAULT_HOLD_MAX_WAIT_SEC, 1),
          MAX_HOLD_WAIT_SEC,
        );
        const expiresAtIso = isoAfterSeconds(this.deps.clock, waitSec);
        let holdEvent: CoordinatorEvent | null = null;
        const blackboard = await this.deps.db.transaction(async (tx) => {
          const campaignRow = await this.deps.campaignStateStore.requireCampaignRow(
            tx,
            params.campaignId,
          );
          const currentBlackboard = SharedBlackboardSchema.parse(
            JSON.parse(campaignRow.blackboard_json),
          );
          const row = await this.deps.checkpointRepo.findById(
            tx,
            params.targetCallId,
          );
          if (row === null) {
            throw new InvalidTransitionError(
              `Unknown target_call_id ${params.targetCallId} for campaign ${params.campaignId}`,
            );
          }
          const checkpoint = CallCheckpointSchema.parse(
            JSON.parse(row.checkpoint_json),
          );
          if (TERMINAL_CALL_STATUSES.includes(checkpoint.status)) {
            throw new InvalidTransitionError(
              `Cannot enter remote hold from status ${checkpoint.status}`,
            );
          }
          const nextCheckpoint: CallCheckpoint = {
            ...checkpoint,
            status: "ON_REMOTE_HOLD",
            callback_at: null,
            updated_at: nowIso,
          };
          await this.deps.checkpointRepo.upsert(tx, {
            ...row,
            status: "ON_REMOTE_HOLD",
            checkpoint_json: JSON.stringify(nextCheckpoint),
            updated_at: nowIso,
          });
          await this.deps.timerRepo.cancelByCallAndType(
            tx,
            params.targetCallId,
            "REMOTE_HOLD_TIMEOUT",
          );
          await this.deps.timerRepo.schedule(tx, {
            timer_id: `${params.campaignId}:REMOTE_HOLD_TIMEOUT:${randomUUID()}`,
            campaign_id: params.campaignId,
            target_call_id: params.targetCallId,
            timer_type: "REMOTE_HOLD_TIMEOUT",
            payload_json: JSON.stringify({
              target_call_id: params.targetCallId,
            }),
            fire_at: expiresAtIso,
            status: "PENDING",
            claimed_at: null,
            created_at: nowIso,
          });
          const seq = await this.deps.campaignEventStore.nextSeq(
            tx,
            params.campaignId,
          );
          holdEvent = {
            type: "REMOTE_HOLD_STARTED",
            campaign_id: params.campaignId,
            target_call_id: params.targetCallId,
            ...(params.reason !== undefined ? { reason: params.reason } : {}),
            expires_at: expiresAtIso,
            occurred_at: nowIso,
          };
          await this.deps.campaignEventStore.append(
            tx,
            params.campaignId,
            seq,
            holdEvent,
          );
          return currentBlackboard;
        });
        if (holdEvent !== null) {
          this.deps.eventBus.publish(holdEvent);
        }
        return { blackboard };
      },
    );
  }

  public async resumeRemoteHold(
    campaignId: string,
    targetCallId: string,
  ): Promise<RemoteHoldResult> {
    return this.deps.commandProcessor.execute(
      {
        campaignId,
        commandType: "RESUME_REMOTE_HOLD",
        input: { campaignId, targetCallId },
      },
      async () => {
        const nowIso = toUtcIso(this.deps.clock.nowMs());
        let resumeEvent: CoordinatorEvent | null = null;
        const blackboard = await this.deps.db.transaction(async (tx) => {
          const campaignRow = await this.deps.campaignStateStore.requireCampaignRow(
            tx,
            campaignId,
          );
          const currentBlackboard = SharedBlackboardSchema.parse(
            JSON.parse(campaignRow.blackboard_json),
          );
          const row = await this.deps.checkpointRepo.findById(tx, targetCallId);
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
          const nextCheckpoint: CallCheckpoint = {
            ...checkpoint,
            status: "IN_PROGRESS",
            updated_at: nowIso,
          };
          await this.deps.checkpointRepo.upsert(tx, {
            ...row,
            status: "IN_PROGRESS",
            checkpoint_json: JSON.stringify(nextCheckpoint),
            updated_at: nowIso,
          });
          await this.deps.timerRepo.cancelByCallAndType(
            tx,
            targetCallId,
            "REMOTE_HOLD_TIMEOUT",
          );
          const seq = await this.deps.campaignEventStore.nextSeq(tx, campaignId);
          resumeEvent = {
            type: "REMOTE_HOLD_RESUMED",
            campaign_id: campaignId,
            target_call_id: targetCallId,
            occurred_at: nowIso,
          };
          await this.deps.campaignEventStore.append(
            tx,
            campaignId,
            seq,
            resumeEvent,
          );
          return currentBlackboard;
        });
        if (resumeEvent !== null) {
          this.deps.eventBus.publish(resumeEvent);
        }
        return { blackboard };
      },
    );
  }

  public async expireRemoteHold(
    campaignId: string,
    targetCallId: string,
  ): Promise<RemoteHoldResult> {
    return this.deps.commandProcessor.execute(
      {
        campaignId,
        commandType: "EXPIRE_REMOTE_HOLD",
        input: { campaignId, targetCallId },
      },
      async () => {
        const nowIso = toUtcIso(this.deps.clock.nowMs());
        let expiredEvent: CoordinatorEvent | null = null;
        const blackboard = await this.deps.db.transaction(async (tx) => {
          const campaignRow = await this.deps.campaignStateStore.requireCampaignRow(
            tx,
            campaignId,
          );
          const currentBlackboard = SharedBlackboardSchema.parse(
            JSON.parse(campaignRow.blackboard_json),
          );
          const row = await this.deps.checkpointRepo.findById(tx, targetCallId);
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
          const nextCheckpoint: CallCheckpoint = {
            ...checkpoint,
            status: "FAILED",
            updated_at: nowIso,
          };
          await this.deps.checkpointRepo.upsert(tx, {
            ...row,
            status: "FAILED",
            checkpoint_json: JSON.stringify(nextCheckpoint),
            updated_at: nowIso,
          });
          const seq = await this.deps.campaignEventStore.nextSeq(tx, campaignId);
          expiredEvent = {
            type: "CALL_CHECKPOINTED",
            campaign_id: campaignId,
            target_call_id: targetCallId,
            status: "FAILED",
            resume_anchor: nextCheckpoint.resume_anchor,
            occurred_at: nowIso,
          };
          await this.deps.campaignEventStore.append(
            tx,
            campaignId,
            seq,
            expiredEvent,
          );
          return currentBlackboard;
        });
        if (expiredEvent !== null) {
          this.deps.eventBus.publish(expiredEvent);
        }
        return { blackboard };
      },
    );
  }
}
