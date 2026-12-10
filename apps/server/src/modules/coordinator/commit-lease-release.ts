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
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

export interface ReleaseCommitLockParams {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly leaseToken: string;
  readonly reason: string;
  readonly updatedFacts?: Record<string, unknown>;
}

export interface ReleaseCommitLockResult {
  readonly released: boolean;
  readonly blackboard: SharedBlackboard;
}

type CommitLeaseReleaseDeps = Pick<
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

export class CommitLeaseRelease {
  private readonly deps: CommitLeaseReleaseDeps;

  public constructor(deps: CommitLeaseReleaseDeps) {
    this.deps = deps;
  }

  public async releaseCommitLock(
    params: ReleaseCommitLockParams,
  ): Promise<ReleaseCommitLockResult> {
    return this.deps.commandProcessor.execute(
      {
        campaignId: params.campaignId,
        commandType: "RELEASE_COMMIT_LOCK",
        input: params,
      },
      async () => {
        const nowIso = toUtcIso(this.deps.clock.nowMs());
        let releaseEvent: CoordinatorEvent | null = null;
        const result = await this.deps.db.transaction(
          async (tx): Promise<ReleaseCommitLockResult> => {
            const existingRow =
              await this.deps.campaignStateStore.requireCampaignRow(
                tx,
                params.campaignId,
              );
            const currentBlackboard = SharedBlackboardSchema.parse(
              JSON.parse(existingRow.blackboard_json),
            );
            if (
              existingRow.status !== "LOCKED" ||
              existingRow.lock_holder_call_id !== params.targetCallId ||
              existingRow.lock_lease_token !== params.leaseToken
            ) {
              return { released: false, blackboard: currentBlackboard };
            }
            const releasedRow = await this.deps.campaignRepo.releaseCommitLock(
              tx,
              {
                campaignId: params.campaignId,
                holderCallId: params.targetCallId,
                leaseToken: params.leaseToken,
                nowIso,
              },
            );
            if (releasedRow === null) {
              return { released: false, blackboard: currentBlackboard };
            }
            if (
              params.updatedFacts !== undefined &&
              Object.keys(params.updatedFacts).length > 0
            ) {
              const cpRow = await this.deps.checkpointRepo.findById(
                tx,
                params.targetCallId,
              );
              if (cpRow !== null) {
                const cp = CallCheckpointSchema.parse(
                  JSON.parse(cpRow.checkpoint_json),
                );
                const mergedFacts: Record<string, unknown> = { ...cp.facts };
                for (const [key, val] of Object.entries(params.updatedFacts)) {
                  if (val === null) {
                    delete mergedFacts[key];
                  } else {
                    mergedFacts[key] = val;
                  }
                }
                const updatedCp = {
                  ...cp,
                  facts: mergedFacts,
                  updated_at: nowIso,
                };
                await this.deps.checkpointRepo.upsert(tx, {
                  ...cpRow,
                  status: updatedCp.status,
                  checkpoint_json: JSON.stringify(updatedCp),
                  updated_at: nowIso,
                });
              }
            }
            await this.deps.timerRepo.cancelByType(
              tx,
              params.campaignId,
              "COMMIT_LEASE_EXPIRE",
            );
            const spec = CampaignSpecSchema.parse(
              JSON.parse(existingRow.spec_json),
            );
            const checkpoints = await this.deps.checkpointRepo.listByCampaign(
              tx,
              params.campaignId,
            );
            const candidates: BestCandidate[] = [];
            for (const cpRow of checkpoints) {
              const cp = CallCheckpointSchema.parse(
                JSON.parse(cpRow.checkpoint_json),
              );
              if (
                cp.status === "FAILED" ||
                cp.status === "DECLINED" ||
                Object.keys(cp.facts).length === 0
              ) {
                continue;
              }
              const candidate = this.deps.candidateEvaluator.evaluate({
                spec,
                checkpoint: cp,
                blackboard: currentBlackboard,
              });
              if (candidate !== null) {
                candidates.push(candidate);
              }
            }
            const plugin = this.deps.pluginRegistry?.get(spec.plugin_id);
            const bestCandidate =
              plugin !== undefined
                ? plugin.selectBestCandidate(spec, candidates)
                : (this.deps.rankCandidates !== undefined
                    ? this.deps.rankCandidates(candidates)
                    : [...candidates].sort((a, b) => b.score - a.score))[0] ??
                  null;
            const authoritativeFacts =
              this.deps.campaignStateStore.authoritativeVerifiedFacts(
                existingRow,
                currentBlackboard,
              );
            const nextBlackboard = buildSharedBlackboard({
              campaignId: params.campaignId,
              status: "ACTIVE",
              blackboardVersion: releasedRow.blackboard_version,
              bestCandidate,
              lockState: { status: "UNLOCKED" },
              verifiedUserFacts: authoritativeFacts,
              activeCallCount: currentBlackboard.active_call_count,
              updatedAtIso: nowIso,
            });
            await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
              campaignId: params.campaignId,
              status: "ACTIVE",
              blackboardVersion: releasedRow.blackboard_version,
              blackboardJson: JSON.stringify(nextBlackboard),
              verifiedUserFacts: authoritativeFacts,
              updatedAtIso: nowIso,
            });
            const seq = await this.deps.campaignEventStore.nextSeq(
              tx,
              params.campaignId,
            );
            const event: CoordinatorEvent = {
              type: "LOCK_RELEASED",
              campaign_id: params.campaignId,
              target_call_id: params.targetCallId,
              lease_token: params.leaseToken,
              reason: params.reason,
              blackboard_version: nextBlackboard.blackboard_version,
              best_candidate: nextBlackboard.best_candidate,
              occurred_at: nowIso,
            };
            releaseEvent = event;
            await this.deps.campaignEventStore.append(
              tx,
              params.campaignId,
              seq,
              event,
            );
            return { released: true, blackboard: nextBlackboard };
          },
        );
        if (releaseEvent !== null) {
          this.deps.eventBus.publish(releaseEvent);
          this.deps.eventBus.publishBlackboard(result.blackboard);
        }
        return result;
      },
    );
  }
}
