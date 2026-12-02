import {
  SharedBlackboardSchema,
  type CallCheckpoint,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { toUtcIso } from "../../infra/clock.js";
import { CheckpointRepo } from "../../infra/db/repositories/checkpoint.repo.js";
import { HitlRepo } from "../../infra/db/repositories/hitl.repo.js";
import { buildSharedBlackboard } from "./blackboard-builder.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import type {
  ScheduleCallbackParams,
  SwarmCoordinatorDeps,
} from "./coordinator-types.js";

type VerifiedFactsCoordinatorDeps = Pick<
  SwarmCoordinatorDeps,
  "db" | "clock" | "commandProcessor" | "campaignRepo" | "eventBus"
> & {
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignStateStore: CampaignStateStore;
  readonly getBlackboard: (campaignId: string) => Promise<SharedBlackboard>;
  readonly listCallCheckpoints: (
    campaignId: string,
  ) => Promise<readonly CallCheckpoint[]>;
  readonly scheduleCallback: (
    params: ScheduleCallbackParams,
  ) => Promise<SharedBlackboard>;
};

export class VerifiedFactsCoordinator {
  private readonly deps: VerifiedFactsCoordinatorDeps;

  public constructor(deps: VerifiedFactsCoordinatorDeps) {
    this.deps = deps;
  }

  public async applyVerifiedUserFacts(
    campaignId: string,
    facts: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<void> {
    await this.deps.commandProcessor.execute(
      {
        campaignId,
        commandType: "UPDATE_VERIFIED_FACTS",
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        input: { campaignId, facts },
      },
      async () => {
      const nowIso = this.deps.clock.now().toISOString();
      let bbEvent: CoordinatorEvent | null = null;
      const updatedBlackboard = await this.deps.db.transaction(async (tx) => {
        const existingRow = await this.deps.campaignStateStore.requireCampaignRow(
          tx,
          campaignId,
        );
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(existingRow.blackboard_json),
        );
        const existingVerified =
          this.deps.campaignStateStore.authoritativeVerifiedFacts(
            existingRow,
            currentBlackboard,
          );
        const mergedVerified = { ...existingVerified, ...facts };
        const nextVersion = existingRow.blackboard_version + 1;
        const nextBlackboard = buildSharedBlackboard({
          campaignId,
          status: currentBlackboard.status,
          blackboardVersion: nextVersion,
          bestCandidate: currentBlackboard.best_candidate,
          lockState: currentBlackboard.lock_state,
          verifiedUserFacts: mergedVerified,
          activeCallCount: currentBlackboard.active_call_count,
          updatedAtIso: nowIso,
        });
        const seq = await this.deps.campaignEventStore.nextSeq(tx, campaignId);
        bbEvent = {
          type: "BLACKBOARD_UPDATED",
          campaign_id: campaignId,
          blackboard_version: nextVersion,
          directive: nextBlackboard.directive,
          best_candidate: nextBlackboard.best_candidate,
          verified_user_facts: mergedVerified,
          occurred_at: nowIso,
        };
        await this.deps.campaignEventStore.append(
          tx,
          campaignId,
          seq,
          bbEvent,
        );
        await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
          campaignId,
          status: nextBlackboard.status,
          blackboardVersion: nextVersion,
          blackboardJson: JSON.stringify(nextBlackboard),
          verifiedUserFacts: mergedVerified,
          updatedAtIso: nowIso,
        });
        const hitlRepo = new HitlRepo();
        const openEscalations = await hitlRepo.listOpenByCampaign(tx, campaignId);
        for (const esc of openEscalations) {
          const keys: unknown = JSON.parse(esc.missing_fact_keys_json);
          if (
            Array.isArray(keys) &&
            keys.every((k) => typeof k === "string" && Object.hasOwn(mergedVerified, k))
          ) {
            await hitlRepo.resolve(tx, esc.escalation_id, "RESOLVED", nowIso);
          }
        }
        return nextBlackboard;
      });
      if (bbEvent !== null) {
        this.deps.eventBus.publish(bbEvent);
      }
      this.deps.eventBus.publishBlackboard(updatedBlackboard);
    });

    const blackboard = await this.deps.getBlackboard(campaignId);
    const nowIso = toUtcIso(this.deps.clock.nowMs());
    const isClosed =
      blackboard.status === "BOOKED" ||
      blackboard.status === "FAILED" ||
      blackboard.status === "CANCELLED";
    const waitingCalls = (await this.deps.listCallCheckpoints(campaignId)).filter(
      (checkpoint) =>
        checkpoint.status === "AWAITING_USER_INFO" &&
        (isClosed ||
          (checkpoint.missing_fact_keys !== undefined &&
            checkpoint.missing_fact_keys.every((key) =>
              Object.hasOwn(blackboard.verified_user_facts, key),
            ))),
    );
    if (isClosed) {
      const checkpointRepo = new CheckpointRepo();
      await this.deps.db.transaction(async (tx) => {
        for (const checkpoint of waitingCalls) {
          const existing = await checkpointRepo.findById(tx, checkpoint.target_call_id);
          if (existing !== null) {
            await checkpointRepo.upsert(tx, {
              target_call_id: existing.target_call_id,
              campaign_id: existing.campaign_id,
              target_id: existing.target_id,
              target_name: existing.target_name,
              target_phone: existing.target_phone,
              attempt_count: existing.attempt_count,
              twilio_call_sid: existing.twilio_call_sid,
              conference_name: existing.conference_name,
              counterparty_type: existing.counterparty_type,
              created_at: existing.created_at,
              status: "SUPERSEDED",
              checkpoint_json: JSON.stringify({
                ...checkpoint,
                status: "SUPERSEDED",
                updated_at: nowIso,
              }),
              updated_at: nowIso,
            });
          }
        }
      });
      return;
    }
    for (const checkpoint of waitingCalls) {
      const resumeAnchor = checkpoint.resume_anchor ?? {
        turn_index: 0,
        summary: "Resuming after user supplied requested facts",
        captured_at: nowIso,
      };
      await this.deps.scheduleCallback({
        campaignId,
        targetCallId: checkpoint.target_call_id,
        fireAtIso: nowIso,
        resumeAnchor,
        reason: "USER_FACTS_PROVIDED",
      });
    }
  }
}
