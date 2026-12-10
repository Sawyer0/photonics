import {
  CallCheckpointSchema,
  CampaignSpecSchema,
  SharedBlackboardSchema,
  type BestCandidate,
  type CallCheckpoint,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { buildSharedBlackboard } from "./blackboard-builder.js";
import { InvalidTransitionError } from "../../infra/errors.js";
import type { CandidateEvaluator } from "./candidate-evaluator.js";
import { rankCandidates } from "./near-miss-evaluator.js";
import type { CampaignEventStore } from "./campaign-event-store.js";
import type { CampaignStateStore } from "./campaign-state-store.js";
import type {
  ReportFactParams,
  SwarmCoordinatorDeps,
} from "./coordinator-types.js";

type FactReportCoordinatorDeps = Pick<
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

const ELIGIBLE_STATUSES: readonly CallCheckpoint["status"][] = [
  "QUEUED",
  "DIALING",
  "RINGING",
  "IN_PROGRESS",
  "ON_HOLD",
  "ON_REMOTE_HOLD",
  "OFFER_EXTRACTED",
  "AWAITING_USER_INFO",
  "CALLBACK_SCHEDULED",
];

export class FactReportCoordinator {
  private readonly deps: FactReportCoordinatorDeps;

  public constructor(deps: FactReportCoordinatorDeps) {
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
          const mergedFacts: Record<string, unknown> = { ...checkpoint.facts };
          for (const [key, value] of Object.entries(params.facts)) {
            if (value === null) {
              delete mergedFacts[key];
            } else {
              mergedFacts[key] = value;
            }
          }
          const nextCounterparty =
            params.counterpartyType ?? checkpoint.counterparty_type;
          const nextCheckpoint: CallCheckpoint = {
            ...checkpoint,
            counterparty_type: nextCounterparty,
            facts: mergedFacts,
            caveats: Array.from(
              new Set([...checkpoint.caveats, ...(params.caveats ?? [])]),
            ),
            updated_at: nowIso,
          };
          await this.deps.checkpointRepo.upsert(tx, {
            ...cpRow,
            counterparty_type: nextCounterparty,
            checkpoint_json: JSON.stringify(nextCheckpoint),
            updated_at: nowIso,
          });

          let seq = await this.deps.campaignEventStore.nextSeq(
            tx,
            params.campaignId,
          );
          for (const [factKey, factValue] of Object.entries(params.facts)) {
            const isChange =
              factValue === null ||
              Object.prototype.hasOwnProperty.call(checkpoint.facts, factKey) ||
              (params.caveats?.length ?? 0) > 0;
            const factEvent: CoordinatorEvent = isChange
              ? {
                  type: "FACT_CHANGED",
                  campaign_id: params.campaignId,
                  target_call_id: params.targetCallId,
                  fact_key: factKey,
                  fact_value: factValue,
                  ...(params.caveats !== undefined
                    ? { caveats: [...params.caveats] }
                    : {}),
                  occurred_at: nowIso,
                }
              : {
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

          const checkpointRows = await this.deps.checkpointRepo.listByCampaign(
            tx,
            params.campaignId,
          );
          const candidates: BestCandidate[] = [];
          for (const row of checkpointRows) {
            const parsed = CallCheckpointSchema.parse(
              JSON.parse(row.checkpoint_json),
            );
            const candidateCheckpoint =
              parsed.target_call_id === params.targetCallId
                ? nextCheckpoint
                : parsed;
            if (
              !ELIGIBLE_STATUSES.includes(
                candidateCheckpoint.status,
              )
            ) {
              continue;
            }
            const candidate = this.deps.candidateEvaluator.evaluate({
              spec,
              checkpoint: candidateCheckpoint,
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
              : (rankCandidates(candidates)[0] ?? null);
          const bestChanged =
            JSON.stringify(winner) !== JSON.stringify(currentBlackboard.best_candidate);
          if (!bestChanged) {
            return currentBlackboard;
          }
          const nextVersion = currentBlackboard.blackboard_version + 1;
          const nextBlackboard = buildSharedBlackboard({
            campaignId: params.campaignId,
            status: currentBlackboard.status,
            blackboardVersion: nextVersion,
            bestCandidate: winner,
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
            best_candidate: winner,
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
            nearMisses: [],
          });
          return nextBlackboard;
        });

        for (const event of publishedEvents) {
          this.deps.eventBus.publish(event);
        }
        this.deps.eventBus.publishBlackboard(updatedBlackboard);
        return updatedBlackboard;
      },
    );
  }

}
