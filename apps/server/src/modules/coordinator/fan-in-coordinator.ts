import { randomUUID } from "node:crypto";
import {
  CallCheckpointSchema,
  CampaignSpecSchema,
  SharedBlackboardSchema,
  type BestCandidate,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { toUtcIso } from "../../infra/clock.js";
import { buildSharedBlackboard } from "./blackboard-builder.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import { CandidateEvaluator } from "./candidate-evaluator.js";
import { buildNearMisses } from "./near-miss-evaluator.js";
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

type FanInCoordinatorDeps = Pick<
  SwarmCoordinatorDeps,
  | "db"
  | "clock"
  | "commandProcessor"
  | "campaignRepo"
  | "checkpointRepo"
  | "timerRepo"
  | "eventBus"
  | "pluginRegistry"
  | "rankCandidates"
> & {
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignStateStore: CampaignStateStore;
  readonly candidateEvaluator: CandidateEvaluator;
};

export class FanInCoordinator {
  private readonly deps: FanInCoordinatorDeps;

  public constructor(deps: FanInCoordinatorDeps) {
    this.deps = deps;
  }

  public async handleFanInBarrier(campaignId: string): Promise<SharedBlackboard> {
    return this.deps.commandProcessor.execute(
      { campaignId, commandType: "EVALUATE_FAN_IN_BARRIER", input: { campaignId } },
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
        const spec = CampaignSpecSchema.parse(JSON.parse(row.spec_json));
        const checkpoints = await this.deps.checkpointRepo.listByCampaign(
          tx,
          campaignId,
        );
        const candidates: BestCandidate[] = [];
        for (const cpRow of checkpoints) {
          const checkpoint = CallCheckpointSchema.parse(
            JSON.parse(cpRow.checkpoint_json),
          );
          if (Object.keys(checkpoint.facts).length === 0) {
            continue;
          }
          const candidate = this.deps.candidateEvaluator.evaluate({
            spec,
            checkpoint,
            blackboard: currentBlackboard,
          });
          if (candidate !== null) {
            candidates.push(candidate);
          }
        }
        const plugin = this.deps.pluginRegistry?.get(spec.plugin_id);
        const winner =
          plugin !== undefined
            ? plugin.selectBestCandidate(spec, candidates)
            : (this.deps.rankCandidates !== undefined
                ? this.deps.rankCandidates(candidates)
                : [...candidates].sort((a, b) => b.score - a.score))[0] ?? null;
        if (winner === null) {
          const parsedCheckpoints = checkpoints.map((cpRow) =>
            CallCheckpointSchema.parse(JSON.parse(cpRow.checkpoint_json)),
          );
          const nearMisses = buildNearMisses(
            spec,
            parsedCheckpoints,
            this.deps.candidateEvaluator,
          );
          const approvalEligible =
            nearMisses.length > 0 &&
            spec.fan_in_mode !== "INFO_ONLY" &&
            spec.commit_authority !== "READ_ONLY";
          const nextStatus = approvalEligible ? "ACTIVE" : "FAILED";
          const nextBlackboard = buildSharedBlackboard({
            campaignId,
            status: nextStatus,
            blackboardVersion: row.blackboard_version + 1,
            bestCandidate: null,
            lockState: { status: "UNLOCKED" },
            verifiedUserFacts: authoritativeFacts,
            activeCallCount: approvalEligible ? currentBlackboard.active_call_count : 0,
            updatedAtIso: nowIso,
          });
          await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
            campaignId,
            status: nextStatus,
            blackboardVersion: nextBlackboard.blackboard_version,
            blackboardJson: JSON.stringify(nextBlackboard),
            verifiedUserFacts: authoritativeFacts,
            updatedAtIso: nowIso,
            nearMisses: [...nearMisses],
          });
          if (!approvalEligible) {
            await this.deps.timerRepo.cancelByType(
              tx,
              campaignId,
              "CAMPAIGN_EXPIRE",
            );
          }
          let seq = await this.deps.campaignEventStore.nextSeq(tx, campaignId);
          if (nearMisses.length > 0) {
            const nearMissEvent: CoordinatorEvent = {
              type: "CAMPAIGN_NO_EXACT_MATCH",
              campaign_id: campaignId,
              near_misses: [...nearMisses],
              blackboard_version: nextBlackboard.blackboard_version,
              occurred_at: nowIso,
            };
            await this.deps.campaignEventStore.append(
              tx,
              campaignId,
              seq,
              nearMissEvent,
            );
            this.deps.eventBus.publish(nearMissEvent);
            seq += 1;
          }
          if (!approvalEligible) {
            const failedEvent: CoordinatorEvent = {
              type: "CAMPAIGN_COMPLETED",
              campaign_id: campaignId,
              status: "FAILED",
              winning_call_id: null,
              blackboard_version: nextBlackboard.blackboard_version,
              reason: "NO_CONSTRAINT_SATISFYING_CANDIDATE",
              occurred_at: nowIso,
            };
            await this.deps.campaignEventStore.append(
              tx,
              campaignId,
              seq,
              failedEvent,
            );
            this.deps.eventBus.publish(failedEvent);
          }
          this.deps.eventBus.publishBlackboard(nextBlackboard);
          return nextBlackboard;
        }

        if (spec.fan_in_mode === "INFO_ONLY") {
          const completedBlackboard = buildSharedBlackboard({
            campaignId,
            status: "COMPLETED",
            blackboardVersion: row.blackboard_version + 1,
            bestCandidate: winner,
            lockState: { status: "UNLOCKED" },
            verifiedUserFacts: authoritativeFacts,
            activeCallCount: 0,
            updatedAtIso: nowIso,
          });
          await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
            campaignId,
            status: "COMPLETED",
            blackboardVersion: completedBlackboard.blackboard_version,
            blackboardJson: JSON.stringify(completedBlackboard),
            verifiedUserFacts: authoritativeFacts,
            updatedAtIso: nowIso,
            nearMisses: [],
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
            winning_call_id: winner.target_call_id,
            blackboard_version: completedBlackboard.blackboard_version,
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
          this.deps.eventBus.publishBlackboard(completedBlackboard);
          return completedBlackboard;
        }

        const nextBlackboard = buildSharedBlackboard({
          campaignId,
          status: "ACTIVE",
          blackboardVersion: row.blackboard_version + 1,
          bestCandidate: winner,
          lockState: { status: "UNLOCKED" },
          verifiedUserFacts: authoritativeFacts,
          activeCallCount: currentBlackboard.active_call_count,
          updatedAtIso: nowIso,
        });
        await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
          campaignId,
          status: "ACTIVE",
          blackboardVersion: nextBlackboard.blackboard_version,
          blackboardJson: JSON.stringify(nextBlackboard),
          verifiedUserFacts: authoritativeFacts,
          updatedAtIso: nowIso,
          nearMisses: [],
        });
        const seq = await this.deps.campaignEventStore.nextSeq(tx, campaignId);
        if (
          spec.commit_authority === "REQUIRE_USER_APPROVAL" ||
          spec.commit_authority === "READ_ONLY"
        ) {
          const updatedEvent: CoordinatorEvent = {
            type: "BLACKBOARD_UPDATED",
            campaign_id: campaignId,
            blackboard_version: nextBlackboard.blackboard_version,
            directive: nextBlackboard.directive,
            best_candidate: nextBlackboard.best_candidate,
            occurred_at: nowIso,
          };
          await this.deps.campaignEventStore.append(
            tx,
            campaignId,
            seq,
            updatedEvent,
          );
          this.deps.eventBus.publish(updatedEvent);
        } else {
          const callbackEvent: CoordinatorEvent = {
            type: "CALLBACK_SCHEDULED",
            campaign_id: campaignId,
            target_call_id: winner.target_call_id,
            fire_at: nowIso,
            reason: "CONFIRM_COMMIT",
            blackboard_version: nextBlackboard.blackboard_version,
            occurred_at: nowIso,
          };
          await this.deps.campaignEventStore.append(
            tx,
            campaignId,
            seq,
            callbackEvent,
          );
          await this.deps.timerRepo.schedule(tx, {
            timer_id: randomUUID(),
            campaign_id: campaignId,
            target_call_id: winner.target_call_id,
            timer_type: "CALLBACK_DUE",
            payload_json: JSON.stringify({
              target_call_id: winner.target_call_id,
            }),
            fire_at: nowIso,
            status: "PENDING",
            claimed_at: null,
            created_at: nowIso,
          });
          this.deps.eventBus.publish(callbackEvent);
        }
        this.deps.eventBus.publishBlackboard(nextBlackboard);
        return nextBlackboard;
      });
    });
  }
}
