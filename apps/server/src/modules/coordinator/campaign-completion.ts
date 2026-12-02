import {
  SharedBlackboardSchema,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { toUtcIso } from "../../infra/clock.js";
import { buildSharedBlackboard } from "./blackboard-builder.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

type CampaignCompletionDeps = Pick<
  SwarmCoordinatorDeps,
  | "db"
  | "clock"
  | "commandProcessor"
  | "campaignRepo"
  | "timerRepo"
  | "eventBus"
> & {
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignStateStore: CampaignStateStore;
};

export class CampaignCompletion {
  private readonly deps: CampaignCompletionDeps;

  public constructor(deps: CampaignCompletionDeps) {
    this.deps = deps;
  }

  public async cancelCampaign(
    campaignId: string,
    reason: string = "USER_CANCELLED",
    idempotencyKey?: string,
  ): Promise<SharedBlackboard> {
    return this.deps.commandProcessor.execute(
      {
        campaignId,
        commandType: "COMPLETE_INFO_ONLY",
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        input: { campaignId, reason },
      },
      async () => {
      const nowIso = this.deps.clock.now().toISOString();
      let completedEvent: CoordinatorEvent | null = null;
      const blackboard = await this.deps.db.transaction(async (tx) => {
        const campaignRow = await this.deps.campaignStateStore.requireCampaignRow(
          tx,
          campaignId,
        );
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(campaignRow.blackboard_json),
        );
        if (
          campaignRow.status === "BOOKED" ||
          campaignRow.status === "FAILED" ||
          campaignRow.status === "CANCELLED"
        ) {
          return currentBlackboard;
        }
        const authoritativeFacts =
          this.deps.campaignStateStore.authoritativeVerifiedFacts(
            campaignRow,
            currentBlackboard,
          );
        const nextVersion = currentBlackboard.blackboard_version + 1;
        const nextBlackboard = buildSharedBlackboard({
          campaignId,
          status: "CANCELLED",
          blackboardVersion: nextVersion,
          bestCandidate: currentBlackboard.best_candidate,
          lockState: { status: "UNLOCKED" },
          verifiedUserFacts: authoritativeFacts,
          activeCallCount: 0,
          updatedAtIso: nowIso,
        });
        await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
          campaignId,
          status: "CANCELLED",
          blackboardVersion: nextVersion,
          blackboardJson: JSON.stringify(nextBlackboard),
          verifiedUserFacts: authoritativeFacts,
          updatedAtIso: nowIso,
        });
        await this.deps.timerRepo.cancelByCampaign(tx, campaignId);

        const seq = await this.deps.campaignEventStore.nextSeq(tx, campaignId);
        completedEvent = {
          type: "CAMPAIGN_COMPLETED",
          campaign_id: campaignId,
          status: "CANCELLED",
          winning_call_id: null,
          blackboard_version: nextVersion,
          reason,
          occurred_at: nowIso,
        };
        await this.deps.campaignEventStore.append(
          tx,
          campaignId,
          seq,
          completedEvent,
        );
        return nextBlackboard;
      });

      if (completedEvent !== null) {
        this.deps.eventBus.publish(completedEvent);
        this.deps.eventBus.publishBlackboard(blackboard);
      }
      return blackboard;
    });
  }

  public async completeInfoOnly(campaignId: string): Promise<SharedBlackboard> {
    return this.deps.commandProcessor.execute(
      { campaignId, commandType: "COMPLETE_INFO_ONLY", input: { campaignId } },
      async () => {
      const nowIso = toUtcIso(this.deps.clock.nowMs());
      return this.deps.db.transaction(async (tx) => {
        const row = await this.deps.campaignStateStore.requireCampaignRow(
          tx,
          campaignId,
        );
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(row.blackboard_json),
        );
        if (row.status !== "ACTIVE") {
          return currentBlackboard;
        }
        const authoritativeFacts =
          this.deps.campaignStateStore.authoritativeVerifiedFacts(
            row,
            currentBlackboard,
          );
        const nextBlackboard = buildSharedBlackboard({
          campaignId,
          status: "COMPLETED",
          blackboardVersion: row.blackboard_version + 1,
          bestCandidate: currentBlackboard.best_candidate,
          lockState: { status: "UNLOCKED" },
          verifiedUserFacts: authoritativeFacts,
          activeCallCount: 0,
          updatedAtIso: nowIso,
        });
        await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
          campaignId,
          status: "COMPLETED",
          blackboardVersion: nextBlackboard.blackboard_version,
          blackboardJson: JSON.stringify(nextBlackboard),
          verifiedUserFacts: authoritativeFacts,
          updatedAtIso: nowIso,
        });
        await this.deps.timerRepo.cancelByType(
          tx,
          campaignId,
          "CAMPAIGN_EXPIRE",
        );
        const seq = await this.deps.campaignEventStore.nextSeq(tx, campaignId);
        const completedEvent: CoordinatorEvent = {
          type: "CAMPAIGN_COMPLETED",
          campaign_id: campaignId,
          status: "COMPLETED",
          winning_call_id:
            currentBlackboard.best_candidate?.target_call_id ?? null,
          blackboard_version: nextBlackboard.blackboard_version,
          reason: "INFO_ONLY",
          occurred_at: nowIso,
        };
        await this.deps.campaignEventStore.append(
          tx,
          campaignId,
          seq,
          completedEvent,
        );
        this.deps.eventBus.publish(completedEvent);
        this.deps.eventBus.publishBlackboard(nextBlackboard);
        return nextBlackboard;
      });
    });
  }
}
