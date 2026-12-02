import { randomUUID } from "node:crypto";
import {
  CampaignSpecSchema,
  SharedBlackboardSchema,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { toUtcIso } from "../../infra/clock.js";
import { LockConflictError } from "../../infra/errors.js";
import { buildSharedBlackboard } from "./blackboard-builder.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import type {
  RequestCommitLockParams,
  RequestCommitLockResult,
  ConfirmCommitParams,
  SwarmCoordinatorDeps,
} from "./coordinator-types.js";

type CommitLockCoordinatorDeps = Pick<
  SwarmCoordinatorDeps,
  | "db"
  | "clock"
  | "commandProcessor"
  | "campaignRepo"
  | "timerRepo"
  | "eventBus"
  | "lockLeaseSec"
> & {
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignStateStore: CampaignStateStore;
};

export class CommitLockCoordinator {
  private readonly deps: CommitLockCoordinatorDeps;

  public constructor(deps: CommitLockCoordinatorDeps) {
    this.deps = deps;
  }

  public async requestCommitLock(
    params: RequestCommitLockParams,
  ): Promise<RequestCommitLockResult> {
    return this.deps.commandProcessor.execute(
      {
        campaignId: params.campaignId,
        commandType: "REQUEST_COMMIT_LOCK",
        input: params,
      },
      async () => {
      const nowMs = this.deps.clock.nowMs();
      const nowIso = toUtcIso(nowMs);
      const lockExpiresAtIso = toUtcIso(
        nowMs + this.deps.lockLeaseSec * 1000,
      );
      const leaseToken = randomUUID();
      let lockEvent: CoordinatorEvent | null = null;
      const result = await this.deps.db.transaction(
        async (tx): Promise<RequestCommitLockResult> => {
          const existingRow =
            await this.deps.campaignStateStore.requireCampaignRow(
              tx,
              params.campaignId,
            );
          const currentBlackboard = SharedBlackboardSchema.parse(
            JSON.parse(existingRow.blackboard_json),
          );
          const spec = CampaignSpecSchema.parse(
            JSON.parse(existingRow.spec_json),
          );
          if (
            spec.commit_authority === "READ_ONLY" ||
            spec.fan_in_mode === "INFO_ONLY"
          ) {
            return { granted: false, blackboard: currentBlackboard };
          }
          const authoritativeFacts =
            this.deps.campaignStateStore.authoritativeVerifiedFacts(
              existingRow,
              currentBlackboard,
            );
          if (
            spec.commit_authority === "REQUIRE_USER_APPROVAL" &&
            (authoritativeFacts["user_approved"] !== true ||
              authoritativeFacts["approved_candidate_call_id"] !==
                params.targetCallId)
          ) {
            return { granted: false, blackboard: currentBlackboard };
          }
          const lockedRow = await this.deps.campaignRepo.acquireCommitLock(tx, {
            campaignId: params.campaignId,
            callId: params.targetCallId,
            leaseToken,
            lockExpiresAtIso,
            nowIso,
            expectedBlackboardVersion: params.expectedBlackboardVersion,
          });
          if (lockedRow === null) {
            return { granted: false, blackboard: currentBlackboard };
          }
          const nextBlackboard = buildSharedBlackboard({
            campaignId: params.campaignId,
            status: "LOCKED",
            blackboardVersion: lockedRow.blackboard_version,
            bestCandidate: currentBlackboard.best_candidate,
            lockState: {
              status: "LOCKED",
              holder_call_id: params.targetCallId,
              lease_token: leaseToken,
              lock_expires_at: lockExpiresAtIso,
            },
            verifiedUserFacts: authoritativeFacts,
            activeCallCount: currentBlackboard.active_call_count,
            updatedAtIso: nowIso,
          });
          await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
            campaignId: params.campaignId,
            status: "LOCKED",
            blackboardVersion: lockedRow.blackboard_version,
            blackboardJson: JSON.stringify(nextBlackboard),
            verifiedUserFacts: authoritativeFacts,
            updatedAtIso: nowIso,
          });
          const seq = await this.deps.campaignEventStore.nextSeq(
            tx,
            params.campaignId,
          );
          lockEvent = {
            type: "LOCK_GRANTED",
            campaign_id: params.campaignId,
            target_call_id: params.targetCallId,
            lease_token: leaseToken,
            lock_expires_at: lockExpiresAtIso,
            blackboard_version: lockedRow.blackboard_version,
            occurred_at: nowIso,
          };
          await this.deps.campaignEventStore.append(
            tx,
            params.campaignId,
            seq,
            lockEvent,
          );
          await this.deps.timerRepo.cancelByType(
            tx,
            params.campaignId,
            "COMMIT_LEASE_EXPIRE",
          );
          await this.deps.timerRepo.schedule(tx, {
            timer_id: `${params.campaignId}:COMMIT_LEASE_EXPIRE:${leaseToken}`,
            campaign_id: params.campaignId,
            target_call_id: params.targetCallId,
            timer_type: "COMMIT_LEASE_EXPIRE",
            payload_json: JSON.stringify({ lease_token: leaseToken }),
            fire_at: lockExpiresAtIso,
            status: "PENDING",
            claimed_at: null,
            created_at: nowIso,
          });
          return {
            granted: true,
            lease_token: leaseToken,
            expires_at: lockExpiresAtIso,
            blackboard: nextBlackboard,
          };
        },
      );
      if (lockEvent !== null) {
        this.deps.eventBus.publish(lockEvent);
        this.deps.eventBus.publishBlackboard(result.blackboard);
      }
      return result;
    });
  }

  public async confirmCommit(
    params: ConfirmCommitParams,
  ): Promise<SharedBlackboard> {
    return this.deps.commandProcessor.execute(
      {
        campaignId: params.campaignId,
        commandType: "REQUEST_COMMIT_LOCK",
        input: params,
      },
      async () => {
      const nowIso = this.deps.clock.now().toISOString();
      const confirmationRef = params.confirmationRef ?? randomUUID();
      let completedEvent: CoordinatorEvent | null = null;
      const blackboard = await this.deps.db.transaction(async (tx) => {
        const existingRow =
          await this.deps.campaignStateStore.requireCampaignRow(
            tx,
            params.campaignId,
          );
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(existingRow.blackboard_json),
        );
        const spec = CampaignSpecSchema.parse(JSON.parse(existingRow.spec_json));
        if (
          spec.commit_authority === "READ_ONLY" ||
          spec.fan_in_mode === "INFO_ONLY"
        ) {
          return currentBlackboard;
        }
        const authoritativeFacts =
          this.deps.campaignStateStore.authoritativeVerifiedFacts(
            existingRow,
            currentBlackboard,
          );
        if (
          spec.commit_authority === "REQUIRE_USER_APPROVAL" &&
          (authoritativeFacts["user_approved"] !== true ||
            authoritativeFacts["approved_candidate_call_id"] !==
              params.targetCallId)
        ) {
          throw new LockConflictError(
            `User approval is required before committing campaign ${params.campaignId}`,
            {
              campaign_id: params.campaignId,
              target_call_id: params.targetCallId,
            },
          );
        }
        const confirmedRow = await this.deps.campaignRepo.confirmCommit(tx, {
          campaignId: params.campaignId,
          holderCallId: params.targetCallId,
          winnerCallId: params.targetCallId,
          confirmationRef,
          leaseToken: params.leaseToken,
          nowIso,
        });
        if (confirmedRow === null) {
          throw new LockConflictError(
            `Cannot confirm commit for campaign ${params.campaignId}: invalid or expired lease`,
            {
              campaign_id: params.campaignId,
              target_call_id: params.targetCallId,
            },
          );
        }
        const nextBlackboard = buildSharedBlackboard({
          campaignId: params.campaignId,
          status: "BOOKED",
          blackboardVersion: confirmedRow.blackboard_version,
          bestCandidate: currentBlackboard.best_candidate,
          lockState: { status: "UNLOCKED" },
          verifiedUserFacts: authoritativeFacts,
          activeCallCount: 0,
          updatedAtIso: nowIso,
        });
        await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
          campaignId: params.campaignId,
          status: "BOOKED",
          blackboardVersion: confirmedRow.blackboard_version,
          blackboardJson: JSON.stringify(nextBlackboard),
          verifiedUserFacts: authoritativeFacts,
          updatedAtIso: nowIso,
        });
        await this.deps.timerRepo.cancelByCampaign(tx, params.campaignId);
        const seq = await this.deps.campaignEventStore.nextSeq(
          tx,
          params.campaignId,
        );
        completedEvent = {
          type: "CAMPAIGN_COMPLETED",
          campaign_id: params.campaignId,
          status: "BOOKED",
          winning_call_id: params.targetCallId,
          blackboard_version: confirmedRow.blackboard_version,
          reason: "COMMIT_CONFIRMED",
          occurred_at: nowIso,
        };
        await this.deps.campaignEventStore.append(
          tx,
          params.campaignId,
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
}
