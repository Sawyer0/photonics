import { randomUUID } from "node:crypto";
import {
  CallCheckpointSchema,
  SharedBlackboardSchema,
  type CallCheckpoint,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { InvalidTransitionError } from "../../infra/errors.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import type {
  ScheduleCallbackParams,
  SwarmCoordinatorDeps,
} from "./coordinator-types.js";

type CallbackCoordinatorDeps = Pick<
  SwarmCoordinatorDeps,
  | "db"
  | "clock"
  | "commandProcessor"
  | "eventBus"
  | "checkpointRepo"
  | "timerRepo"
> & {
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignStateStore: CampaignStateStore;
};

export class CallbackCoordinator {
  private readonly deps: CallbackCoordinatorDeps;

  public constructor(deps: CallbackCoordinatorDeps) {
    this.deps = deps;
  }

  public async scheduleCallback(
    params: ScheduleCallbackParams,
  ): Promise<SharedBlackboard> {
    return this.deps.commandProcessor.execute(
      {
        campaignId: params.campaignId,
        commandType: "SCHEDULE_CALLBACK",
        input: params,
      },
      async () => {
      const nowIso = this.deps.clock.now().toISOString();
      const publishedEvents: CoordinatorEvent[] = [];
      const blackboard = await this.deps.db.transaction(async (tx) => {
        const campaignRow = await this.deps.campaignStateStore.requireCampaignRow(
          tx,
          params.campaignId,
        );
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(campaignRow.blackboard_json),
        );
        const cpRow = await this.deps.checkpointRepo.findById(
          tx,
          params.targetCallId,
        );
        if (cpRow === null) {
          throw new InvalidTransitionError(
            `Unknown target_call_id ${params.targetCallId} for campaign ${params.campaignId}`,
          );
        }
        const checkpoint = CallCheckpointSchema.parse(
          JSON.parse(cpRow.checkpoint_json),
        );
        const resumeAnchor = params.resumeAnchor ?? checkpoint.resume_anchor ?? {
          turn_index: 0,
          summary: `Callback for campaign ${params.campaignId}`,
          captured_at: nowIso,
        };
        const nextCheckpoint: CallCheckpoint = {
          ...checkpoint,
          status: "CALLBACK_SCHEDULED",
          resume_anchor: resumeAnchor,
          callback_at: params.fireAtIso,
          updated_at: nowIso,
        };
        await this.deps.checkpointRepo.upsert(tx, {
          ...cpRow,
          status: "CALLBACK_SCHEDULED",
          checkpoint_json: JSON.stringify(nextCheckpoint),
          updated_at: nowIso,
        });

        let seq = await this.deps.campaignEventStore.nextSeq(
          tx,
          params.campaignId,
        );
        const checkpointEvent: CoordinatorEvent = {
          type: "CALL_CHECKPOINTED",
          campaign_id: params.campaignId,
          target_call_id: params.targetCallId,
          status: "CALLBACK_SCHEDULED",
          resume_anchor: resumeAnchor,
          occurred_at: nowIso,
        };
        await this.deps.campaignEventStore.append(
          tx,
          params.campaignId,
          seq,
          checkpointEvent,
        );
        publishedEvents.push(checkpointEvent);
        seq += 1;
        const callbackEvent: CoordinatorEvent = {
          type: "CALLBACK_SCHEDULED",
          campaign_id: params.campaignId,
          target_call_id: params.targetCallId,
          fire_at: params.fireAtIso,
          reason: params.reason,
          occurred_at: nowIso,
        };
        await this.deps.campaignEventStore.append(
          tx,
          params.campaignId,
          seq,
          callbackEvent,
        );
        publishedEvents.push(callbackEvent);
        await this.deps.timerRepo.schedule(tx, {
          timer_id: randomUUID(),
          campaign_id: params.campaignId,
          target_call_id: params.targetCallId,
          timer_type: "CALLBACK_DUE",
          payload_json: JSON.stringify({
            target_call_id: params.targetCallId,
          }),
          fire_at: params.fireAtIso,
          status: "PENDING",
          claimed_at: null,
          created_at: nowIso,
        });
        return currentBlackboard;
      });

      for (const event of publishedEvents) {
        this.deps.eventBus.publish(event);
        this.deps.eventBus.publishBlackboard(blackboard);
      }
      return blackboard;
    });
  }

  public async checkpointAwaitingUserInfo(params: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly missingFactKeys: readonly string[];
  }): Promise<void> {
    await this.deps.commandProcessor.execute(
      {
        campaignId: params.campaignId,
        commandType: "FIRE_CALLBACK",
        input: params,
      },
      async () => {
      const nowIso = this.deps.clock.now().toISOString();
      let checkpointEvent: CoordinatorEvent | null = null;
      await this.deps.db.transaction(async (tx) => {
        const cpRow = await this.deps.checkpointRepo.findById(
          tx,
          params.targetCallId,
        );
        if (cpRow === null) {
          throw new InvalidTransitionError(
            `Unknown target_call_id ${params.targetCallId} for campaign ${params.campaignId}`,
          );
        }
        const checkpoint = CallCheckpointSchema.parse(
          JSON.parse(cpRow.checkpoint_json),
        );
        const resumeAnchor = checkpoint.resume_anchor ?? {
          turn_index: 0,
          summary: `Awaiting user info: ${params.missingFactKeys.join(", ")}`,
          captured_at: nowIso,
        };
        const nextCheckpoint: CallCheckpoint = {
          ...checkpoint,
          status: "AWAITING_USER_INFO",
          missing_fact_keys: [...params.missingFactKeys],
          resume_anchor: resumeAnchor,
          updated_at: nowIso,
        };
        await this.deps.checkpointRepo.upsert(tx, {
          ...cpRow,
          status: "AWAITING_USER_INFO",
          checkpoint_json: JSON.stringify(nextCheckpoint),
          updated_at: nowIso,
        });
        const event: CoordinatorEvent = {
          type: "CALL_CHECKPOINTED",
          campaign_id: params.campaignId,
          target_call_id: params.targetCallId,
          status: "AWAITING_USER_INFO",
          resume_anchor: resumeAnchor,
          occurred_at: nowIso,
        };
        checkpointEvent = event;
        await this.deps.campaignEventStore.append(
          tx,
          params.campaignId,
          await this.deps.campaignEventStore.nextSeq(
            tx,
            params.campaignId,
          ),
          event,
        );
      });
      if (checkpointEvent !== null) {
        this.deps.eventBus.publish(checkpointEvent);
      }
    });
  }
}
