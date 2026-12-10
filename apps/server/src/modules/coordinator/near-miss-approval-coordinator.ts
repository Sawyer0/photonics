import { randomUUID } from "node:crypto";
import {
  CallCheckpointSchema,
  CampaignSpecSchema,
  NearMissSummarySchema,
  SharedBlackboardSchema,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { z } from "zod";
import { buildSharedBlackboard } from "./blackboard-builder.js";
import { InvalidTransitionError } from "../../infra/errors.js";
import type { CandidateEvaluator } from "./candidate-evaluator.js";
import type { CampaignEventStore } from "./campaign-event-store.js";
import type { CampaignStateStore } from "./campaign-state-store.js";
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

type NearMissApprovalCoordinatorDeps = Pick<
  SwarmCoordinatorDeps,
  | "db"
  | "clock"
  | "commandProcessor"
  | "campaignRepo"
  | "checkpointRepo"
  | "timerRepo"
  | "eventBus"
> & {
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignStateStore: CampaignStateStore;
  readonly candidateEvaluator: CandidateEvaluator;
};

export class NearMissApprovalCoordinator {
  private readonly deps: NearMissApprovalCoordinatorDeps;

  public constructor(deps: NearMissApprovalCoordinatorDeps) {
    this.deps = deps;
  }

  public async approveNearMiss(
    campaignId: string,
    targetCallId: string,
    constraintField: string,
    idempotencyKey?: string,
  ): Promise<SharedBlackboard> {
    return this.deps.commandProcessor.execute(
      {
        campaignId,
        commandType: "APPROVE_NEAR_MISS",
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        input: { campaignId, targetCallId, constraintField },
      },
      async () => {
        const nowIso = this.deps.clock.now().toISOString();
        const published: CoordinatorEvent[] = [];
        const blackboard = await this.deps.db.transaction(async (tx) => {
          const row = await this.deps.campaignStateStore.requireCampaignRow(
            tx,
            campaignId,
          );
          if (row.status !== "ACTIVE") {
            throw new InvalidTransitionError(
              `Campaign ${campaignId} is not active for near-miss approval`,
            );
          }
          const spec = CampaignSpecSchema.parse(JSON.parse(row.spec_json));
          if (
            spec.fan_in_mode === "INFO_ONLY" ||
            spec.commit_authority === "READ_ONLY"
          ) {
            throw new InvalidTransitionError(
              `Campaign ${campaignId} is not eligible for near-miss approval`,
            );
          }
          const current = SharedBlackboardSchema.parse(
            JSON.parse(row.blackboard_json),
          );
          const cpRow = await this.deps.checkpointRepo.findById(tx, targetCallId);
          if (cpRow === null) {
            throw new InvalidTransitionError(
              `Unknown target_call_id ${targetCallId} for campaign ${campaignId}`,
            );
          }
          const checkpoint = CallCheckpointSchema.parse(
            JSON.parse(cpRow.checkpoint_json),
          );
          const nearMisses = z
            .array(NearMissSummarySchema)
            .parse(JSON.parse(row.near_misses_json ?? "[]"));
          const nearMiss = nearMisses.find(
            (entry) => entry.target_call_id === targetCallId,
          );
          const requestedViolations = nearMiss?.violations.filter(
            (violation) => violation.field === constraintField,
          ) ?? [];
          if (
            nearMiss === undefined ||
            requestedViolations.length !== 1 ||
            nearMiss.violations.length !== 1
          ) {
            throw new InvalidTransitionError(
              `No single-constraint near-miss ${constraintField} for ${targetCallId}`,
            );
          }
          const relaxedSpec = {
            ...spec,
            hard_constraints: spec.hard_constraints.filter(
              (constraint) => constraint.field !== constraintField,
            ),
          };
          const candidate = this.deps.candidateEvaluator.evaluate({
            spec: relaxedSpec,
            checkpoint,
            blackboard: current,
          });
          if (candidate === null) {
            throw new InvalidTransitionError(
              `Call ${targetCallId} is not eligible after relaxing ${constraintField}`,
            );
          }
          const verifiedFacts =
            this.deps.campaignStateStore.authoritativeVerifiedFacts(row, current);
          const nextVersion = row.blackboard_version + 1;
          const nextBlackboard = buildSharedBlackboard({
            campaignId,
            status: "ACTIVE",
            blackboardVersion: nextVersion,
            bestCandidate: candidate,
            lockState: { status: "UNLOCKED" },
            verifiedUserFacts: verifiedFacts,
            activeCallCount: current.active_call_count,
            updatedAtIso: nowIso,
          });
          await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
            campaignId,
            status: "ACTIVE",
            blackboardVersion: nextVersion,
            blackboardJson: JSON.stringify(nextBlackboard),
            verifiedUserFacts: verifiedFacts,
            updatedAtIso: nowIso,
            nearMisses: [],
          });
          let seq = await this.deps.campaignEventStore.nextSeq(tx, campaignId);
          const updatedEvent: CoordinatorEvent = {
            type: "BLACKBOARD_UPDATED",
            campaign_id: campaignId,
            blackboard_version: nextVersion,
            directive: nextBlackboard.directive,
            best_candidate: candidate,
            occurred_at: nowIso,
          };
          await this.deps.campaignEventStore.append(tx, campaignId, seq, updatedEvent);
          published.push(updatedEvent);
          seq += 1;
          const callbackEvent: CoordinatorEvent = {
            type: "CALLBACK_SCHEDULED",
            campaign_id: campaignId,
            target_call_id: targetCallId,
            fire_at: nowIso,
            reason: "RELAX_CONSTRAINT_APPROVED",
            blackboard_version: nextVersion,
            occurred_at: nowIso,
          };
          await this.deps.campaignEventStore.append(tx, campaignId, seq, callbackEvent);
          published.push(callbackEvent);
          await this.deps.timerRepo.schedule(tx, {
            timer_id: randomUUID(),
            campaign_id: campaignId,
            target_call_id: targetCallId,
            timer_type: "CALLBACK_DUE",
            payload_json: JSON.stringify({ target_call_id: targetCallId }),
            fire_at: nowIso,
            status: "PENDING",
            claimed_at: null,
            created_at: nowIso,
          });
          return nextBlackboard;
        });
        for (const event of published) {
          this.deps.eventBus.publish(event);
        }
        this.deps.eventBus.publishBlackboard(blackboard);
        return blackboard;
      },
    );
  }
}
