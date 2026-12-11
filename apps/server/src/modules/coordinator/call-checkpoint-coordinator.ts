import {
  CallCheckpointSchema,
  CampaignSpecSchema,
  SharedBlackboardSchema,
  type CallCheckpoint,
  type CallStatus,
  type CampaignSpec,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { toUtcIso } from "../../infra/clock.js";
import { InvalidTransitionError } from "../../infra/errors.js";
import { buildSharedBlackboard } from "./blackboard-builder.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import { TargetDialer } from "./target-dialer.js";
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

type CallCheckpointCoordinatorDeps = Pick<
  SwarmCoordinatorDeps,
  | "db"
  | "clock"
  | "commandProcessor"
  | "eventBus"
  | "campaignRepo"
  | "checkpointRepo"
  | "twilioGateway"
  | "publicBaseUrl"
  | "twilioFromNumber"
> & {
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignStateStore: CampaignStateStore;
  readonly targetDialer: TargetDialer;
  readonly campaignExpireSec: number;
  readonly getCampaignSpec: (campaignId: string) => Promise<CampaignSpec>;
  readonly listCallCheckpoints: (
    campaignId: string,
  ) => Promise<readonly CallCheckpoint[]>;
  readonly completeInfoOnly: (
    campaignId: string,
  ) => Promise<SharedBlackboard>;
};

export class CallCheckpointCoordinator {
  private readonly deps: CallCheckpointCoordinatorDeps;

  public constructor(deps: CallCheckpointCoordinatorDeps) {
    this.deps = deps;
  }

  public async activateQueuedTargets(
    campaignId: string,
    prioritizedTargetCallIds: readonly string[] = [],
  ): Promise<void> {
    await this.deps.commandProcessor.execute(
      {
        campaignId,
        commandType: "ACTIVATE_QUEUED_TARGETS",
        input: { campaignId, prioritizedTargetCallIds },
      },
      async () => {
      if (
        this.deps.twilioGateway === undefined ||
        this.deps.publicBaseUrl === undefined ||
        this.deps.twilioFromNumber === undefined
      ) {
        return;
      }
      const fallbackFromNumber = this.deps.twilioFromNumber;
      const campaign = await this.deps.db.transaction(async (tx) => {
        const row = await this.deps.campaignStateStore.requireCampaignRow(
          tx,
          campaignId,
        );
        const spec = CampaignSpecSchema.parse(JSON.parse(row.spec_json));
        if (row.status !== "ACTIVE") {
          return undefined;
        }
        const rows = await this.deps.checkpointRepo.listByCampaign(
          tx,
          campaignId,
        );
        const checkpoints = rows.map((item) =>
          CallCheckpointSchema.parse(JSON.parse(item.checkpoint_json)),
        );
        const activeCount = checkpoints.filter((checkpoint) =>
          checkpoint.status === "DIALING" ||
          checkpoint.status === "RINGING" ||
          checkpoint.status === "IN_PROGRESS" ||
          checkpoint.status === "ON_HOLD" ||
          checkpoint.status === "AWAITING_USER_INFO",
        ).length;
        const availableSlots = Math.max(0, spec.max_concurrency - activeCount);
        const prioritySet = new Set(prioritizedTargetCallIds);
        const queuedTargets = checkpoints
          .filter((checkpoint) => checkpoint.status === "QUEUED")
          .sort((a, b) => {
            const aPri = prioritySet.has(a.target_call_id) ? 0 : 1;
            const bPri = prioritySet.has(b.target_call_id) ? 0 : 1;
            return aPri - bPri;
          })
          .slice(0, availableSlots)
          .map((checkpoint) =>
            spec.targets.find((target) => target.id === checkpoint.target_id),
          )
          .filter((target) => target !== undefined);
        if (queuedTargets.length === 0) {
          return undefined;
        }
        return {
          targets: queuedTargets,
          expiresAtIso: toUtcIso(
            Date.parse(row.created_at) +
              this.deps.campaignExpireSec * 1000,
          ),
          pluginId: spec.plugin_id,
          fromNumber: spec.twilio_from_number ?? fallbackFromNumber,
        };
      });
      if (campaign === undefined) {
        return;
      }
      await this.deps.targetDialer.dialTargetsInParallel({
        campaignId,
        targets: campaign.targets,
        twilioGateway: this.deps.twilioGateway,
        publicBaseUrl: this.deps.publicBaseUrl,
        fromNumber: campaign.fromNumber,
        expiresAtIso: campaign.expiresAtIso,
        pluginId: campaign.pluginId,
      });
      await this.refreshActiveCallCount(campaignId);
    });
  }

  public async dialScheduledCallback(
    campaignId: string,
    targetCallId: string,
  ): Promise<void> {
    await this.updateCallCheckpointStatus(campaignId, targetCallId, "QUEUED");
    await this.activateQueuedTargets(campaignId, [targetCallId]);
  }

  public async updateCallCheckpointStatus(
    campaignId: string,
    targetCallId: string,
    status: CallStatus,
    twilioCallSid?: string,
  ): Promise<void> {
    await this.deps.commandProcessor.execute(
      {
        campaignId,
        commandType: "UPDATE_CALL_STATUS",
        input: { campaignId, targetCallId, status, twilioCallSid },
      },
      async () => {
      const nowIso = toUtcIso(this.deps.clock.nowMs());
      let event: CoordinatorEvent | null = null;
      await this.deps.db.transaction(async (tx) => {
        const row = await this.deps.checkpointRepo.findById(tx, targetCallId);
        if (row === null) {
          throw new InvalidTransitionError(
            `Unknown target_call_id ${targetCallId} for campaign ${campaignId}`,
          );
        }
        const checkpoint = CallCheckpointSchema.parse(
          JSON.parse(row.checkpoint_json),
        );
        if (checkpoint.status === status) {
          return;
        }
        const nextCheckpoint: CallCheckpoint = {
          ...checkpoint,
          status,
          updated_at: nowIso,
        };
        await this.deps.checkpointRepo.upsert(tx, {
          ...row,
          status,
          ...(twilioCallSid !== undefined
            ? { twilio_call_sid: twilioCallSid }
            : {}),
          checkpoint_json: JSON.stringify(nextCheckpoint),
          updated_at: nowIso,
        });
        event = {
          type: "CALL_CHECKPOINTED",
          campaign_id: campaignId,
          target_call_id: targetCallId,
          status,
          resume_anchor: nextCheckpoint.resume_anchor,
          occurred_at: nowIso,
        };
        await this.deps.campaignEventStore.append(
          tx,
          campaignId,
          await this.deps.campaignEventStore.nextSeq(tx, campaignId),
          event,
        );
      });
      if (event !== null) {
        this.deps.eventBus.publish(event);
      }
    });
    if (status === "COMPLETED" || status === "FAILED" || status === "ABORTED") {
      await this.activateQueuedTargets(campaignId);
      const spec = await this.deps.getCampaignSpec(campaignId);
      if (spec.fan_in_mode === "INFO_ONLY") {
        const calls = await this.deps.listCallCheckpoints(campaignId);
        if (
          calls.every(
            (call) =>
              call.status === "COMPLETED" ||
              call.status === "FAILED" ||
              call.status === "ABORTED",
          )
        ) {
          await this.deps.completeInfoOnly(campaignId);
        }
      }
    }
  }

  private async refreshActiveCallCount(campaignId: string): Promise<void> {
    const nowIso = toUtcIso(this.deps.clock.nowMs());
    const blackboard = await this.deps.db.transaction(async (tx) => {
      const row = await this.deps.campaignStateStore.requireCampaignRow(
        tx,
        campaignId,
      );
      const current = SharedBlackboardSchema.parse(
        JSON.parse(row.blackboard_json),
      );
      const calls = await this.deps.checkpointRepo.listByCampaign(
        tx,
        campaignId,
      );
      const activeCallCount = calls.filter((call) =>
        call.status === "DIALING" ||
        call.status === "RINGING" ||
        call.status === "IN_PROGRESS" ||
        call.status === "ON_HOLD" ||
        call.status === "AWAITING_USER_INFO",
      ).length;
      const next = buildSharedBlackboard({
        campaignId,
        status: current.status,
        blackboardVersion: current.blackboard_version,
        bestCandidate: current.best_candidate,
        lockState: current.lock_state,
        verifiedUserFacts: current.verified_user_facts,
        activeCallCount,
        updatedAtIso: nowIso,
      });
      await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
        campaignId,
        status: next.status,
        blackboardVersion: next.blackboard_version,
        blackboardJson: JSON.stringify(next),
        verifiedUserFacts: next.verified_user_facts,
        updatedAtIso: nowIso,
      });
      return next;
    });
    this.deps.eventBus.publishBlackboard(blackboard);
  }
}
