import { randomUUID } from "node:crypto";
import {
  CallCheckpointSchema,
  CampaignSpecSchema,
  SharedBlackboardSchema,
  type CallCheckpoint,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { buildSharedBlackboard } from "./blackboard-builder.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import { InvalidTransitionError } from "../../infra/errors.js";
import { CandidateEvaluator } from "./candidate-evaluator.js";
import type {
  ReportFactParams,
  SwarmCoordinatorDeps,
} from "./coordinator-types.js";

type CandidateCoordinatorDeps = Pick<
  SwarmCoordinatorDeps,
  | "db"
  | "clock"
  | "commandProcessor"
  | "campaignRepo"
  | "checkpointRepo"
  | "timerRepo"
  | "eventBus"
  | "pluginRegistry"
> & {
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignStateStore: CampaignStateStore;
  readonly candidateEvaluator: CandidateEvaluator;
};

export class CandidateCoordinator {
  private readonly deps: CandidateCoordinatorDeps;

  public constructor(deps: CandidateCoordinatorDeps) {
    this.deps = deps;
  }

  public async reportFact(params: ReportFactParams): Promise<SharedBlackboard> {
    return this.deps.commandProcessor.execute(
      { campaignId: params.campaignId, commandType: "REPORT_FACT", input: params },
      async () => {
      const nowIso = this.deps.clock.now().toISOString();
      const publishedEvents: CoordinatorEvent[] = [];
      const updatedBlackboard = await this.deps.db.transaction(async (tx) => {
        const campaignRow = await this.deps.campaignStateStore.requireCampaignRow(
          tx,
          params.campaignId,
        );
        if (["BOOKED", "FAILED", "CANCELLED"].includes(campaignRow.status)) {
          throw new InvalidTransitionError(
            `Cannot report facts for terminal campaign ${params.campaignId}`,
          );
        }
        const spec = CampaignSpecSchema.parse(JSON.parse(campaignRow.spec_json));
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(campaignRow.blackboard_json),
        );
        const authoritativeFacts =
          this.deps.campaignStateStore.authoritativeVerifiedFacts(
            campaignRow,
            currentBlackboard,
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
        const mergedFacts: Record<string, unknown> = {
          ...checkpoint.facts,
          ...params.facts,
        };
        const nextCounterparty =
          params.counterpartyType ?? checkpoint.counterparty_type;
        const nextCheckpoint: CallCheckpoint = {
          ...checkpoint,
          counterparty_type: nextCounterparty,
          facts: mergedFacts,
          caveats: Array.from(new Set([...checkpoint.caveats, ...(params.caveats ?? [])])),
          updated_at: nowIso,
        };
        await this.deps.checkpointRepo.upsert(tx, {
          ...cpRow,
          counterparty_type: nextCounterparty,
          checkpoint_json: JSON.stringify(nextCheckpoint),
          updated_at: nowIso,
        });

        const factEntries = Object.entries(params.facts);
        if (factEntries.length === 0) {
          return currentBlackboard;
        }
        let seq = await this.deps.campaignEventStore.nextSeq(
          tx,
          params.campaignId,
        );
        for (const [factKey, factValue] of factEntries) {
          const factEvent: CoordinatorEvent = {
            type: "FACT_REPORTED",
            campaign_id: params.campaignId,
            target_call_id: params.targetCallId,
            fact_key: factKey,
            fact_value: factValue,
            confidence: params.confidence ?? 1,
            occurred_at: nowIso,
          };
          await this.deps.campaignEventStore.append(
            tx,
            params.campaignId,
            seq,
            factEvent,
          );
          publishedEvents.push(factEvent);
          seq += 1;
        }

        const nextBest = this.deps.candidateEvaluator.evaluate({
          spec,
          checkpoint: nextCheckpoint,
          blackboard: currentBlackboard,
        });
        if (nextBest === null) {
          return currentBlackboard;
        }
        const currentBest = currentBlackboard.best_candidate;
        const plugin = this.deps.pluginRegistry?.get(spec.plugin_id);
        const selectedBest =
          plugin !== undefined
            ? plugin.selectBestCandidate(
                spec,
                currentBest === null ? [nextBest] : [currentBest, nextBest],
              )
            : nextBest.score > (currentBest?.score ?? Number.NEGATIVE_INFINITY)
              ? nextBest
              : currentBest;
        if (selectedBest?.target_call_id !== params.targetCallId) {
          return currentBlackboard;
        }
        const nextVersion = currentBlackboard.blackboard_version + 1;
        const nextBlackboard = buildSharedBlackboard({
          campaignId: params.campaignId,
          status: currentBlackboard.status,
          blackboardVersion: nextVersion,
          bestCandidate: selectedBest,
          lockState: currentBlackboard.lock_state,
          verifiedUserFacts: authoritativeFacts,
          activeCallCount: currentBlackboard.active_call_count,
          updatedAtIso: nowIso,
        });
        const bbEvent: CoordinatorEvent = {
          type: "BLACKBOARD_UPDATED",
          campaign_id: params.campaignId,
          blackboard_version: nextVersion,
          directive: nextBlackboard.directive,
          best_candidate: selectedBest,
          occurred_at: nowIso,
        };
        await this.deps.campaignEventStore.append(
          tx,
          params.campaignId,
          seq,
          bbEvent,
        );
        publishedEvents.push(bbEvent);
        await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
          campaignId: params.campaignId,
          status: nextBlackboard.status,
          blackboardVersion: nextVersion,
          blackboardJson: JSON.stringify(nextBlackboard),
          verifiedUserFacts: authoritativeFacts,
          updatedAtIso: nowIso,
        });
        return nextBlackboard;
      });

      for (const event of publishedEvents) {
        this.deps.eventBus.publish(event);
      }
      this.deps.eventBus.publishBlackboard(updatedBlackboard);
      return updatedBlackboard;
    });
  }

  public async approveCandidate(
    campaignId: string,
    targetCallId: string,
    idempotencyKey?: string,
  ): Promise<SharedBlackboard> {
    return this.deps.commandProcessor.execute(
      {
        campaignId,
        commandType: "RECOMPUTE_BEST_CANDIDATE",
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        input: { campaignId, targetCallId },
      },
      async () => {
      const nowIso = this.deps.clock.now().toISOString();
      let updatedEvent: CoordinatorEvent | null = null;
      let callbackEvent: CoordinatorEvent | null = null;
      const blackboard = await this.deps.db.transaction(async (tx) => {
        const row = await this.deps.campaignStateStore.requireCampaignRow(
          tx,
          campaignId,
        );
        const spec = CampaignSpecSchema.parse(JSON.parse(row.spec_json));
        const current = SharedBlackboardSchema.parse(
          JSON.parse(row.blackboard_json),
        );
        if (spec.commit_authority !== "REQUIRE_USER_APPROVAL") {
          throw new InvalidTransitionError(
            `Campaign ${campaignId} does not require user approval`,
          );
        }
        if (current.best_candidate?.target_call_id !== targetCallId) {
          throw new InvalidTransitionError(
            `Call ${targetCallId} is not the current best candidate`,
          );
        }
        const verifiedFacts =
          this.deps.campaignStateStore.authoritativeVerifiedFacts(row, current);
        const approvedFacts = {
          ...verifiedFacts,
          user_approved: true,
          approved_candidate_call_id: targetCallId,
        };
        const nextBlackboard = buildSharedBlackboard({
          campaignId,
          status: current.status,
          blackboardVersion: row.blackboard_version + 1,
          bestCandidate: current.best_candidate,
          lockState: current.lock_state,
          verifiedUserFacts: approvedFacts,
          activeCallCount: current.active_call_count,
          updatedAtIso: nowIso,
        });
        updatedEvent = {
          type: "BLACKBOARD_UPDATED",
          campaign_id: campaignId,
          blackboard_version: nextBlackboard.blackboard_version,
          directive: nextBlackboard.directive,
          best_candidate: nextBlackboard.best_candidate,
          verified_user_facts: approvedFacts,
          occurred_at: nowIso,
        };
        let seq = await this.deps.campaignEventStore.nextSeq(tx, campaignId);
        await this.deps.campaignEventStore.append(tx, campaignId, seq, updatedEvent);
        const cpRow = await this.deps.checkpointRepo.findById(tx, targetCallId);
        const isLiveHeld = cpRow !== null && CallCheckpointSchema.parse(JSON.parse(cpRow.checkpoint_json)).status === "ON_HOLD";
        if (!isLiveHeld) {
          seq += 1;
          callbackEvent = {
            type: "CALLBACK_SCHEDULED",
            campaign_id: campaignId,
            target_call_id: targetCallId,
            fire_at: nowIso,
            reason: "USER_APPROVED",
            blackboard_version: nextBlackboard.blackboard_version,
            occurred_at: nowIso,
          };
          await this.deps.campaignEventStore.append(tx, campaignId, seq, callbackEvent);
          await this.deps.timerRepo.schedule(tx, {
            timer_id: randomUUID(), campaign_id: campaignId, target_call_id: targetCallId,
            timer_type: "CALLBACK_DUE", payload_json: JSON.stringify({ target_call_id: targetCallId }),
            fire_at: nowIso, status: "PENDING", claimed_at: null, created_at: nowIso,
          });
        }
        await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
          campaignId,
          status: nextBlackboard.status,
          blackboardVersion: nextBlackboard.blackboard_version,
          blackboardJson: JSON.stringify(nextBlackboard),
          verifiedUserFacts: approvedFacts,
          updatedAtIso: nowIso,
        });
        return nextBlackboard;
      });
      if (updatedEvent !== null) {
        this.deps.eventBus.publish(updatedEvent);
      }
      if (callbackEvent !== null) {
        this.deps.eventBus.publish(callbackEvent);
      }
      this.deps.eventBus.publishBlackboard(blackboard);
      return blackboard;
    });
  }
}
