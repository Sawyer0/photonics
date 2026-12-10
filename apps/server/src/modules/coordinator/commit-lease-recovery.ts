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
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

type CommitLeaseRecoveryDeps = Pick<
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

export class CommitLeaseRecovery {
  private readonly deps: CommitLeaseRecoveryDeps;

  public constructor(deps: CommitLeaseRecoveryDeps) {
    this.deps = deps;
  }

  public async expireCommitLease(
    campaignId: string,
    targetCallId: string,
    leaseToken: string,
  ): Promise<SharedBlackboard> {
    return this.deps.commandProcessor.execute(
      { campaignId, commandType: "RECOVER_EXPIRED_LOCK", input: { campaignId } },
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
        if (
          row.status !== "LOCKED" ||
          row.lock_lease_token !== leaseToken ||
          row.lock_expires_at === null ||
          row.lock_expires_at > nowIso
        ) {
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
        const runnerUps: BestCandidate[] = [];
        for (const cpRow of checkpoints) {
          if (cpRow.target_call_id === targetCallId) {
            continue;
          }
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
            runnerUps.push(candidate);
          }
        }
        const plugin = this.deps.pluginRegistry?.get(spec.plugin_id);
        const runnerUp =
          plugin !== undefined
            ? plugin.selectBestCandidate(spec, runnerUps)
            : runnerUps.sort((a, b) => b.score - a.score)[0] ?? null;

        const releasedRow = await this.deps.campaignRepo.releaseCommitLock(tx, {
          campaignId,
          holderCallId: row.lock_holder_call_id ?? targetCallId,
          leaseToken,
          nowIso,
        });
        if (releasedRow === null) {
          return currentBlackboard;
        }
        const nextBlackboard = buildSharedBlackboard({
          campaignId,
          status: "ACTIVE",
          blackboardVersion: releasedRow.blackboard_version,
          bestCandidate: runnerUp,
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
        });

        let seq = await this.deps.campaignEventStore.nextSeq(tx, campaignId);
        const expiredEvent: CoordinatorEvent = {
          type: "LOCK_EXPIRED",
          campaign_id: campaignId,
          target_call_id: targetCallId,
          lease_token: leaseToken,
          blackboard_version: nextBlackboard.blackboard_version,
          best_candidate: nextBlackboard.best_candidate,
          occurred_at: nowIso,
        };
        await this.deps.campaignEventStore.append(
          tx,
          campaignId,
          seq,
          expiredEvent,
        );
        this.deps.eventBus.publish(expiredEvent);
        seq += 1;

        if (runnerUp !== null) {
          const callbackEvent: CoordinatorEvent = {
            type: "CALLBACK_SCHEDULED",
            campaign_id: campaignId,
            target_call_id: runnerUp.target_call_id,
            fire_at: nowIso,
            reason: "RUNNER_UP_PROMOTED",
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
            target_call_id: runnerUp.target_call_id,
            timer_type: "CALLBACK_DUE",
            payload_json: JSON.stringify({
              target_call_id: runnerUp.target_call_id,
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
