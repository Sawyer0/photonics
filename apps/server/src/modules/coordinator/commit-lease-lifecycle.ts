import {
  SharedBlackboardSchema,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { randomUUID } from "node:crypto";
import { toUtcIso } from "../../infra/clock.js";
import { buildSharedBlackboard } from "./blackboard-builder.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

const MAX_LEASE_LIFETIME_MS = 180_000;

export interface RenewCommitLockParams {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly leaseToken: string;
}

export interface RenewCommitLockResult {
  readonly renewed: boolean;
  readonly lockExpiresAtIso?: string;
  readonly blackboard: SharedBlackboard;
}

type CommitLeaseLifecycleDeps = Pick<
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

export class CommitLeaseLifecycle {
  private readonly deps: CommitLeaseLifecycleDeps;

  public constructor(deps: CommitLeaseLifecycleDeps) {
    this.deps = deps;
  }

  public async renewCommitLock(
    params: RenewCommitLockParams,
  ): Promise<RenewCommitLockResult> {
    return this.deps.commandProcessor.execute(
      {
        campaignId: params.campaignId,
        commandType: "RENEW_COMMIT_LOCK",
        input: params,
      },
      async () => {
        const nowMs = this.deps.clock.nowMs();
        const nowIso = toUtcIso(nowMs);
        let renewEvent: CoordinatorEvent | null = null;
        const result = await this.deps.db.transaction(
          async (tx): Promise<RenewCommitLockResult> => {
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
              existingRow.lock_lease_token !== params.leaseToken ||
              existingRow.lock_expires_at === null ||
              existingRow.lock_expires_at <= nowIso
            ) {
              return { renewed: false, blackboard: currentBlackboard };
            }
            const acquiredMs =
              typeof existingRow.lock_acquired_at === "string"
                ? Date.parse(existingRow.lock_acquired_at)
                : nowMs;
            const maxExpiryMs = acquiredMs + MAX_LEASE_LIFETIME_MS;
            if (nowMs >= maxExpiryMs) {
              return { renewed: false, blackboard: currentBlackboard };
            }
            const nextExpiryMs = Math.min(
              nowMs + this.deps.lockLeaseSec * 1000,
              maxExpiryMs,
            );
            if (nextExpiryMs <= Date.parse(existingRow.lock_expires_at)) {
              return { renewed: false, blackboard: currentBlackboard };
            }
            const nextExpiresAtIso = toUtcIso(nextExpiryMs);
            const renewedRow = await this.deps.campaignRepo.renewCommitLock(
              tx,
              {
                campaignId: params.campaignId,
                holderCallId: params.targetCallId,
                leaseToken: params.leaseToken,
                lockExpiresAtIso: nextExpiresAtIso,
                nowIso,
              },
            );
            if (renewedRow === null) {
              return { renewed: false, blackboard: currentBlackboard };
            }
            const authoritativeFacts =
              this.deps.campaignStateStore.authoritativeVerifiedFacts(
                existingRow,
                currentBlackboard,
              );
            const nextBlackboard = buildSharedBlackboard({
              campaignId: params.campaignId,
              status: "LOCKED",
              blackboardVersion: renewedRow.blackboard_version,
              bestCandidate: currentBlackboard.best_candidate,
              lockState: {
                status: "LOCKED",
                holder_call_id: params.targetCallId,
                lease_token: params.leaseToken,
                lock_expires_at: nextExpiresAtIso,
              },
              verifiedUserFacts: authoritativeFacts,
              activeCallCount: currentBlackboard.active_call_count,
              updatedAtIso: nowIso,
            });
            await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
              campaignId: params.campaignId,
              status: "LOCKED",
              blackboardVersion: renewedRow.blackboard_version,
              blackboardJson: JSON.stringify(nextBlackboard),
              verifiedUserFacts: authoritativeFacts,
              updatedAtIso: nowIso,
            });
            await this.deps.timerRepo.cancelByType(
              tx,
              params.campaignId,
              "COMMIT_LEASE_EXPIRE",
            );
            await this.deps.timerRepo.schedule(tx, {
              timer_id: randomUUID(),
              campaign_id: params.campaignId,
              target_call_id: params.targetCallId,
              timer_type: "COMMIT_LEASE_EXPIRE",
              payload_json: JSON.stringify({
                lease_token: params.leaseToken,
                holder_call_id: params.targetCallId,
              }),
              fire_at: nextExpiresAtIso,
              status: "PENDING",
              claimed_at: null,
              created_at: nowIso,
            });
            const seq = await this.deps.campaignEventStore.nextSeq(
              tx,
              params.campaignId,
            );
            const event: CoordinatorEvent = {
              type: "LOCK_RENEWED",
              campaign_id: params.campaignId,
              target_call_id: params.targetCallId,
              lease_token: params.leaseToken,
              lock_expires_at: nextExpiresAtIso,
              blackboard_version: nextBlackboard.blackboard_version,
              occurred_at: nowIso,
            };
            renewEvent = event;
            await this.deps.campaignEventStore.append(
              tx,
              params.campaignId,
              seq,
              event,
            );
            return {
              renewed: true,
              lockExpiresAtIso: nextExpiresAtIso,
              blackboard: nextBlackboard,
            };
          },
        );
        if (renewEvent !== null) {
          this.deps.eventBus.publish(renewEvent);
          this.deps.eventBus.publishBlackboard(result.blackboard);
        }
        return result;
      },
    );
  }
}
