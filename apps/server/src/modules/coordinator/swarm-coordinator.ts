import { randomUUID } from "node:crypto";
import {
  CallCheckpointSchema,
  CampaignSpecSchema,
  SharedBlackboardSchema,
  type BestCandidate,
  type CallCheckpoint,
  type CampaignSpec,
  type CoordinatorEvent,
  type CounterpartyType,
  type ResumeAnchor,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { toUtcIso, type Clock } from "../../infra/clock.js";
import type { DbClient, DbTransaction } from "../../infra/db/client.js";
import type { CampaignRepo, CampaignRow } from "../../infra/db/repositories/campaign.repo.js";
import type { CheckpointRepo } from "../../infra/db/repositories/checkpoint.repo.js";
import type { EventLogRepo } from "../../infra/db/repositories/event-log.repo.js";
import type { TimerRepo } from "../../infra/db/repositories/timer.repo.js";
import {
  CampaignNotFoundError,
  InvalidTransitionError,
  LockConflictError,
} from "../../infra/errors.js";
import type { Logger } from "../../infra/logger.js";
import type { TwilioGateway } from "../../infra/twilio/twilio-gateway.js";
import type { PolicyGateService } from "../policy-gate/policy-gate.service.js";
import { buildSharedBlackboard } from "./blackboard-builder.js";
import type { CampaignMailbox } from "./campaign-mailbox.js";
import { evaluateConstraints, scoreCandidate } from "./constraint-evaluator.js";
import type { EventBus } from "./event-bus.js";
import type { ReplayedCampaignState, StateReplayer } from "./state-replayer.js";

export interface SwarmCoordinatorDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly mailbox: CampaignMailbox;
  readonly eventBus: EventBus;
  readonly campaignRepo: CampaignRepo;
  readonly eventLogRepo: EventLogRepo;
  readonly checkpointRepo: CheckpointRepo;
  readonly timerRepo: TimerRepo;
  readonly replayer: StateReplayer;
  readonly lockLeaseSec: number;
  readonly campaignExpireSec?: number;
  readonly twilioGateway?: TwilioGateway;
  readonly publicBaseUrl?: string;
  readonly twilioFromNumber?: string;
  readonly policyGate?: PolicyGateService;
  readonly rankCandidates?: (candidates: readonly BestCandidate[]) => readonly BestCandidate[];
}

export interface ReportFactParams {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly facts: Readonly<Record<string, unknown>>;
  readonly confidence?: number;
  readonly counterpartyType?: CounterpartyType;
}

export interface RequestCommitLockParams {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly expectedBlackboardVersion: number;
}

export type RequestCommitLockResult =
  | {
      readonly granted: true;
      readonly lease_token: string;
      readonly expires_at: string;
      readonly blackboard: SharedBlackboard;
    }
  | {
      readonly granted: false;
      readonly blackboard: SharedBlackboard;
    };

export interface ConfirmCommitParams {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly leaseToken: string;
  readonly confirmationRef?: string;
}

export interface ScheduleCallbackParams {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly fireAtIso: string;
  readonly resumeAnchor: ResumeAnchor;
  readonly reason: string;
}

const DEFAULT_CAMPAIGN_EXPIRE_SEC = 3600;
const VerifiedFactsSchema = SharedBlackboardSchema.shape.verified_user_facts;

function authoritativeVerifiedFacts(
  row: CampaignRow,
  blackboard: SharedBlackboard,
): Record<string, unknown> {
  const stored = VerifiedFactsSchema.parse(JSON.parse(row.verified_user_facts_json));
  return Object.keys(stored).length > 0 ? stored : { ...blackboard.verified_user_facts };
}

export class SwarmCoordinator {
  private readonly deps: SwarmCoordinatorDeps;
  private readonly campaignExpireSec: number;

  public constructor(deps: SwarmCoordinatorDeps) {
    this.deps = deps;
    this.campaignExpireSec = deps.campaignExpireSec ?? DEFAULT_CAMPAIGN_EXPIRE_SEC;
  }

  public async createCampaign(spec: CampaignSpec): Promise<SharedBlackboard> {
    const validatedSpec = CampaignSpecSchema.parse(spec);
    return this.deps.mailbox.enqueue(validatedSpec.campaign_id, async () => {
      const nowMs = this.deps.clock.nowMs();
      const nowIso = toUtcIso(nowMs);
      const expiresAtIso = toUtcIso(nowMs + this.campaignExpireSec * 1000);

      const blackboard = buildSharedBlackboard({
        campaignId: validatedSpec.campaign_id,
        status: "ACTIVE",
        blackboardVersion: 0,
        bestCandidate: null,
        lockState: { status: "UNLOCKED" },
        verifiedUserFacts: validatedSpec.verified_user_facts ?? {},
        activeCallCount: validatedSpec.targets.length,
        updatedAtIso: nowIso,
      });

      const createdEvent: CoordinatorEvent = {
        type: "CAMPAIGN_CREATED",
        campaign_id: validatedSpec.campaign_id,
        spec: validatedSpec,
        expires_at: expiresAtIso,
        occurred_at: nowIso,
      };

      await this.deps.db.transaction(async (tx) => {
        if (this.deps.policyGate !== undefined) {
          await this.deps.policyGate.validateCampaign(tx, validatedSpec);
        }

        await this.deps.campaignRepo.create(tx, {
          campaign_id: validatedSpec.campaign_id,
          status: "ACTIVE",
          blackboard_version: 0,
          spec_json: JSON.stringify(validatedSpec),
          blackboard_json: JSON.stringify(blackboard),
          verified_user_facts_json: JSON.stringify(blackboard.verified_user_facts),
          lock_holder_call_id: null,
          lock_lease_token: null,
          lock_expires_at: null,
          winner_call_id: null,
          confirmation_ref: null,
          created_at: nowIso,
          updated_at: nowIso,
        });

        for (const target of validatedSpec.targets) {
          const targetCallId = `${validatedSpec.campaign_id}:${target.id}`;
          const checkpoint: CallCheckpoint = {
            target_call_id: targetCallId,
            campaign_id: validatedSpec.campaign_id,
            target_id: target.id,
            target_name: target.name,
            target_phone: target.phone,
            status: "QUEUED",
            counterparty_type: "UNKNOWN",
            attempt_count: 0,
            last_blackboard_version: 0,
            facts: {},
            resume_anchor: null,
            callback_at: null,
            updated_at: nowIso,
          };
          await this.deps.checkpointRepo.upsert(tx, {
            target_call_id: targetCallId,
            campaign_id: validatedSpec.campaign_id,
            target_id: target.id,
            target_name: target.name,
            target_phone: target.phone,
            status: "QUEUED",
            attempt_count: 0,
            twilio_call_sid: null,
            conference_name: null,
            counterparty_type: "UNKNOWN",
            checkpoint_json: JSON.stringify(checkpoint),
            created_at: nowIso,
            updated_at: nowIso,
          });
        }

        await this.appendEvent(tx, validatedSpec.campaign_id, 1, createdEvent);
        if (validatedSpec.fan_in_mode === "COLLECT_AND_RANK") {
          const barrierSec = validatedSpec.fan_in_barrier_sec ?? 60;
          const barrierFireAtIso = toUtcIso(nowMs + barrierSec * 1000);
          const pendingCallIds = validatedSpec.targets.map(
            (target) => `${validatedSpec.campaign_id}:${target.id}`,
          );
          await this.appendEvent(tx, validatedSpec.campaign_id, 2, {
            type: "FAN_IN_BARRIER_SET",
            campaign_id: validatedSpec.campaign_id,
            expires_at: barrierFireAtIso,
            pending_call_ids: pendingCallIds,
            occurred_at: nowIso,
          });
          await this.deps.timerRepo.schedule(tx, {
            timer_id: randomUUID(),
            campaign_id: validatedSpec.campaign_id,
            target_call_id: null,
            timer_type: "FAN_IN_BARRIER",
            payload_json: JSON.stringify({ campaign_id: validatedSpec.campaign_id }),
            fire_at: barrierFireAtIso,
            status: "PENDING",
            claimed_at: null,
            created_at: nowIso,
          });
        }
        await this.deps.timerRepo.schedule(tx, {
          timer_id: randomUUID(),
          campaign_id: validatedSpec.campaign_id,
          target_call_id: null,
          timer_type: "CAMPAIGN_EXPIRE",
          payload_json: JSON.stringify({ campaign_id: validatedSpec.campaign_id }),
          fire_at: expiresAtIso,
          status: "PENDING",
          claimed_at: null,
          created_at: nowIso,
        });
      });

      this.deps.eventBus.publish(createdEvent);
      this.deps.eventBus.publishBlackboard(blackboard);
      if (
        this.deps.twilioGateway !== undefined &&
        this.deps.publicBaseUrl !== undefined &&
        this.deps.twilioFromNumber !== undefined
      ) {
        const targetsToDial = validatedSpec.targets.slice(0, validatedSpec.max_concurrency);
        await this.dialTargetsInParallel(
          validatedSpec.campaign_id,
          targetsToDial,
          this.deps.twilioGateway,
          this.deps.publicBaseUrl,
          this.deps.twilioFromNumber,
        );
      }
      this.deps.logger.info(
        { campaign_id: validatedSpec.campaign_id, event: "campaign_created" },
        "campaign_created",
      );
      return blackboard;
    });
  }

  public async reportFact(params: ReportFactParams): Promise<SharedBlackboard> {
    return this.deps.mailbox.enqueue(params.campaignId, async () => {
      const nowIso = this.deps.clock.now().toISOString();
      const publishedEvents: CoordinatorEvent[] = [];

      const updatedBlackboard = await this.deps.db.transaction(async (tx) => {
        const campaignRow = await this.requireCampaignRow(tx, params.campaignId);
        if (["BOOKED", "FAILED", "CANCELLED"].includes(campaignRow.status)) {
          throw new InvalidTransitionError(
            `Cannot report facts for terminal campaign ${params.campaignId}`,
          );
        }
        const spec = CampaignSpecSchema.parse(JSON.parse(campaignRow.spec_json));
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(campaignRow.blackboard_json),
        );
        const authoritativeFacts = authoritativeVerifiedFacts(campaignRow, currentBlackboard);

        const cpRow = await this.deps.checkpointRepo.findById(tx, params.targetCallId);
        if (cpRow === null) {
          throw new InvalidTransitionError(
            `Unknown target_call_id ${params.targetCallId} for campaign ${params.campaignId}`,
          );
        }
        const checkpoint = CallCheckpointSchema.parse(JSON.parse(cpRow.checkpoint_json));
        const mergedFacts: Record<string, unknown> = {
          ...checkpoint.facts,
          ...params.facts,
        };
        const nextCounterparty = params.counterpartyType ?? checkpoint.counterparty_type;
        const nextCheckpoint: CallCheckpoint = {
          ...checkpoint,
          counterparty_type: nextCounterparty,
          facts: mergedFacts,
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

        let seq = await this.nextSeq(tx, params.campaignId);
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
          await this.appendEvent(tx, params.campaignId, seq, factEvent);
          publishedEvents.push(factEvent);
          seq += 1;
        }

        const evaluation = evaluateConstraints(mergedFacts, spec.hard_constraints);
        if (!evaluation.satisfied) {
          return currentBlackboard;
        }

        const candidateScore = scoreCandidate(mergedFacts, spec.ranking_rules);
        const currentBest = currentBlackboard.best_candidate;
        if (currentBest !== null && candidateScore < currentBest.score) {
          return currentBlackboard;
        }
        if (
          currentBest !== null &&
          candidateScore === currentBest.score &&
          currentBest.target_call_id !== params.targetCallId
        ) {
          return currentBlackboard;
        }

        const nextVersion = currentBlackboard.blackboard_version + 1;
        const nextBest = {
          target_call_id: params.targetCallId,
          target_name: checkpoint.target_name,
          score: candidateScore,
          facts: mergedFacts,
          updated_at: nowIso,
        };

        const nextBlackboard = buildSharedBlackboard({
          campaignId: params.campaignId,
          status: currentBlackboard.status,
          blackboardVersion: nextVersion,
          bestCandidate: nextBest,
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
          best_candidate: nextBest,
          occurred_at: nowIso,
        };
        await this.appendEvent(tx, params.campaignId, seq, bbEvent);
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

      for (const evt of publishedEvents) {
        this.deps.eventBus.publish(evt);
      }
      this.deps.eventBus.publishBlackboard(updatedBlackboard);
      return updatedBlackboard;
    });
  }

  public async requestCommitLock(
    params: RequestCommitLockParams,
  ): Promise<RequestCommitLockResult> {
    return this.deps.mailbox.enqueue(params.campaignId, async () => {
      const nowMs = this.deps.clock.nowMs();
      const nowIso = toUtcIso(nowMs);
      const lockExpiresAtIso = toUtcIso(nowMs + this.deps.lockLeaseSec * 1000);
      const leaseToken = randomUUID();
      let lockEvent: CoordinatorEvent | null = null;

      const result = await this.deps.db.transaction(async (tx): Promise<RequestCommitLockResult> => {
        const existingRow = await this.requireCampaignRow(tx, params.campaignId);
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(existingRow.blackboard_json),
        );
        const spec = CampaignSpecSchema.parse(JSON.parse(existingRow.spec_json));
        if (spec.commit_authority === "READ_ONLY") {
          return { granted: false, blackboard: currentBlackboard };
        }
        const authoritativeFacts = authoritativeVerifiedFacts(existingRow, currentBlackboard);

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

        const seq = await this.nextSeq(tx, params.campaignId);
        lockEvent = {
          type: "LOCK_GRANTED",
          campaign_id: params.campaignId,
          target_call_id: params.targetCallId,
          lease_token: leaseToken,
          lock_expires_at: lockExpiresAtIso,
          blackboard_version: lockedRow.blackboard_version,
          occurred_at: nowIso,
        };
        await this.appendEvent(tx, params.campaignId, seq, lockEvent);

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
      });

      if (lockEvent !== null) {
        this.deps.eventBus.publish(lockEvent);
        this.deps.eventBus.publishBlackboard(result.blackboard);
      }
      return result;
    });
  }

  public async confirmCommit(params: ConfirmCommitParams): Promise<SharedBlackboard> {
    return this.deps.mailbox.enqueue(params.campaignId, async () => {
      const nowIso = this.deps.clock.now().toISOString();
      const confirmationRef = params.confirmationRef ?? randomUUID();
      let completedEvent: CoordinatorEvent | null = null;

      const blackboard = await this.deps.db.transaction(async (tx) => {
        const existingRow = await this.requireCampaignRow(tx, params.campaignId);
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(existingRow.blackboard_json),
        );
        const spec = CampaignSpecSchema.parse(JSON.parse(existingRow.spec_json));
        if (spec.commit_authority === "READ_ONLY") {
          return currentBlackboard;
        }
        const authoritativeFacts = authoritativeVerifiedFacts(existingRow, currentBlackboard);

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
            { campaign_id: params.campaignId, target_call_id: params.targetCallId },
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

        const seq = await this.nextSeq(tx, params.campaignId);
        completedEvent = {
          type: "CAMPAIGN_COMPLETED",
          campaign_id: params.campaignId,
          status: "BOOKED",
          winning_call_id: params.targetCallId,
          blackboard_version: confirmedRow.blackboard_version,
          reason: "COMMIT_CONFIRMED",
          occurred_at: nowIso,
        };
        await this.appendEvent(tx, params.campaignId, seq, completedEvent);

        return nextBlackboard;
      });

      if (completedEvent !== null) {
        this.deps.eventBus.publish(completedEvent);
        this.deps.eventBus.publishBlackboard(blackboard);
      }
      return blackboard;
    });
  }

  public async scheduleCallback(params: ScheduleCallbackParams): Promise<SharedBlackboard> {
    return this.deps.mailbox.enqueue(params.campaignId, async () => {
      const nowIso = this.deps.clock.now().toISOString();
      const publishedEvents: CoordinatorEvent[] = [];

      const blackboard = await this.deps.db.transaction(async (tx) => {
        const campaignRow = await this.requireCampaignRow(tx, params.campaignId);
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(campaignRow.blackboard_json),
        );
        const cpRow = await this.deps.checkpointRepo.findById(tx, params.targetCallId);
        if (cpRow === null) {
          throw new InvalidTransitionError(
            `Unknown target_call_id ${params.targetCallId} for campaign ${params.campaignId}`,
          );
        }
        const checkpoint = CallCheckpointSchema.parse(JSON.parse(cpRow.checkpoint_json));
        const nextCheckpoint: CallCheckpoint = {
          ...checkpoint,
          status: "CALLBACK_SCHEDULED",
          resume_anchor: params.resumeAnchor,
          callback_at: params.fireAtIso,
          updated_at: nowIso,
        };

        await this.deps.checkpointRepo.upsert(tx, {
          ...cpRow,
          status: "CALLBACK_SCHEDULED",
          checkpoint_json: JSON.stringify(nextCheckpoint),
          updated_at: nowIso,
        });

        let seq = await this.nextSeq(tx, params.campaignId);
        const checkpointEvent: CoordinatorEvent = {
          type: "CALL_CHECKPOINTED",
          campaign_id: params.campaignId,
          target_call_id: params.targetCallId,
          status: "CALLBACK_SCHEDULED",
          resume_anchor: params.resumeAnchor,
          occurred_at: nowIso,
        };
        await this.appendEvent(tx, params.campaignId, seq, checkpointEvent);
        publishedEvents.push(checkpointEvent);
        seq += 1;

        const callbackEvent: CoordinatorEvent = {
          type: "CALLBACK_SCHEDULED",
          campaign_id: params.campaignId,
          target_call_id: params.targetCallId,
          fire_at: params.fireAtIso,
          reason: params.reason,
          occurred_at: nowIso,
        };
        await this.appendEvent(tx, params.campaignId, seq, callbackEvent);
        publishedEvents.push(callbackEvent);

        await this.deps.timerRepo.schedule(tx, {
          timer_id: randomUUID(),
          campaign_id: params.campaignId,
          target_call_id: params.targetCallId,
          timer_type: "CALLBACK_DUE",
          payload_json: JSON.stringify({ target_call_id: params.targetCallId }),
          fire_at: params.fireAtIso,
          status: "PENDING",
          claimed_at: null,
          created_at: nowIso,
        });

        return currentBlackboard;
      });

      for (const evt of publishedEvents) {
        this.deps.eventBus.publish(evt);
        this.deps.eventBus.publishBlackboard(blackboard);
      }
      return blackboard;
    });
  }

  public async cancelCampaign(
    campaignId: string,
    reason: string = "USER_CANCELLED",
  ): Promise<SharedBlackboard> {
    return this.deps.mailbox.enqueue(campaignId, async () => {
      const nowIso = this.deps.clock.now().toISOString();
      let completedEvent: CoordinatorEvent | null = null;

      const blackboard = await this.deps.db.transaction(async (tx) => {
        const campaignRow = await this.requireCampaignRow(tx, campaignId);
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(campaignRow.blackboard_json),
        );
        const authoritativeFacts = authoritativeVerifiedFacts(campaignRow, currentBlackboard);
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

        const seq = await this.nextSeq(tx, campaignId);
        completedEvent = {
          type: "CAMPAIGN_COMPLETED",
          campaign_id: campaignId,
          status: "CANCELLED",
          winning_call_id: null,
          blackboard_version: nextVersion,
          reason,
          occurred_at: nowIso,
        };
        await this.appendEvent(tx, campaignId, seq, completedEvent);

        return nextBlackboard;
      });

      if (completedEvent !== null) {
        this.deps.eventBus.publish(completedEvent);
        this.deps.eventBus.publishBlackboard(blackboard);
      }
      return blackboard;
    });
  }

  public async handleFanInBarrier(campaignId: string): Promise<SharedBlackboard> {
    return this.deps.mailbox.enqueue(campaignId, async () => {
      const nowIso = toUtcIso(this.deps.clock.nowMs());
      return this.deps.db.transaction(async (tx) => {
        const row = await this.requireCampaignRow(tx, campaignId);
        const currentBlackboard = SharedBlackboardSchema.parse(JSON.parse(row.blackboard_json));
        if (row.status !== "ACTIVE") {
          return currentBlackboard;
        }
        const authoritativeFacts = authoritativeVerifiedFacts(row, currentBlackboard);
        const spec = CampaignSpecSchema.parse(JSON.parse(row.spec_json));
        const checkpoints = await this.deps.checkpointRepo.listByCampaign(tx, campaignId);
        const candidates: BestCandidate[] = [];
        for (const cpRow of checkpoints) {
          const cp = CallCheckpointSchema.parse(JSON.parse(cpRow.checkpoint_json));
          if (Object.keys(cp.facts).length === 0) {
            continue;
          }
          const evalResult = evaluateConstraints(cp.facts, spec.hard_constraints);
          if (!evalResult.satisfied) {
            continue;
          }
          candidates.push({
            target_call_id: cp.target_call_id,
            target_name: cp.target_name,
            score: scoreCandidate(cp.facts, spec.ranking_rules),
            facts: cp.facts,
            updated_at: cp.updated_at,
          });
        }
        const ranked =
          this.deps.rankCandidates !== undefined
            ? this.deps.rankCandidates(candidates)
            : [...candidates].sort((a, b) => b.score - a.score);
        const winner = ranked[0] ?? null;
        if (winner === null) {
          const failedBlackboard = buildSharedBlackboard({
            campaignId,
            status: "FAILED",
            blackboardVersion: row.blackboard_version + 1,
            bestCandidate: null,
            lockState: { status: "UNLOCKED" },
            verifiedUserFacts: authoritativeFacts,
            activeCallCount: 0,
            updatedAtIso: nowIso,
          });
          await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
            campaignId,
            status: "FAILED",
            blackboardVersion: failedBlackboard.blackboard_version,
            blackboardJson: JSON.stringify(failedBlackboard),
            verifiedUserFacts: authoritativeFacts,
            updatedAtIso: nowIso,
          });
          const seq = await this.nextSeq(tx, campaignId);
          const failedEvent: CoordinatorEvent = {
            type: "CAMPAIGN_COMPLETED",
            campaign_id: campaignId,
            status: "FAILED",
            winning_call_id: null,
            blackboard_version: failedBlackboard.blackboard_version,
            reason: "NO_CONSTRAINT_SATISFYING_CANDIDATE",
            occurred_at: nowIso,
          };
          await this.appendEvent(tx, campaignId, seq, failedEvent);
          this.deps.eventBus.publish(failedEvent);
          this.deps.eventBus.publishBlackboard(failedBlackboard);
          return failedBlackboard;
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
        });
        const seq = await this.nextSeq(tx, campaignId);
        const callbackEvent: CoordinatorEvent = {
          type: "CALLBACK_SCHEDULED",
          campaign_id: campaignId,
          target_call_id: winner.target_call_id,
          fire_at: nowIso,
          reason:
            spec.commit_authority === "REQUIRE_USER_APPROVAL"
              ? "REQUIRE_USER_APPROVAL"
              : "CONFIRM_COMMIT",
          blackboard_version: nextBlackboard.blackboard_version,
          occurred_at: nowIso,
        };
        await this.appendEvent(tx, campaignId, seq, callbackEvent);
        this.deps.eventBus.publish(callbackEvent);
        this.deps.eventBus.publishBlackboard(nextBlackboard);
        return nextBlackboard;
      });
    });
  }

  public async completeInfoOnly(campaignId: string): Promise<SharedBlackboard> {
    return this.deps.mailbox.enqueue(campaignId, async () => {
      const nowIso = toUtcIso(this.deps.clock.nowMs());
      return this.deps.db.transaction(async (tx) => {
        const row = await this.requireCampaignRow(tx, campaignId);
        const currentBlackboard = SharedBlackboardSchema.parse(JSON.parse(row.blackboard_json));
        if (row.status !== "ACTIVE") {
          return currentBlackboard;
        }
        const authoritativeFacts = authoritativeVerifiedFacts(row, currentBlackboard);
        const nextBlackboard = buildSharedBlackboard({
          campaignId,
          status: "BOOKED",
          blackboardVersion: row.blackboard_version + 1,
          bestCandidate: currentBlackboard.best_candidate,
          lockState: { status: "UNLOCKED" },
          verifiedUserFacts: authoritativeFacts,
          activeCallCount: 0,
          updatedAtIso: nowIso,
        });
        await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
          campaignId,
          status: "BOOKED",
          blackboardVersion: nextBlackboard.blackboard_version,
          blackboardJson: JSON.stringify(nextBlackboard),
          verifiedUserFacts: authoritativeFacts,
          updatedAtIso: nowIso,
        });
        const seq = await this.nextSeq(tx, campaignId);
        const bookedEvent: CoordinatorEvent = {
          type: "CAMPAIGN_COMPLETED",
          campaign_id: campaignId,
          status: "BOOKED",
          winning_call_id: currentBlackboard.best_candidate?.target_call_id ?? null,
          blackboard_version: nextBlackboard.blackboard_version,
          reason: "INFO_ONLY",
          occurred_at: nowIso,
        };
        await this.appendEvent(tx, campaignId, seq, bookedEvent);
        this.deps.eventBus.publish(bookedEvent);
        this.deps.eventBus.publishBlackboard(nextBlackboard);
        return nextBlackboard;
      });
    });
  }

  public async expireCommitLease(
    campaignId: string,
    targetCallId: string,
    leaseToken: string,
  ): Promise<SharedBlackboard> {
    return this.deps.mailbox.enqueue(campaignId, async () => {
      const nowIso = toUtcIso(this.deps.clock.nowMs());
      return this.deps.db.transaction(async (tx) => {
        const row = await this.requireCampaignRow(tx, campaignId);
        const currentBlackboard = SharedBlackboardSchema.parse(JSON.parse(row.blackboard_json));
        if (
          row.status !== "LOCKED" ||
          row.lock_lease_token !== leaseToken ||
          row.lock_expires_at === null ||
          row.lock_expires_at > nowIso
        ) {
          return currentBlackboard;
        }
        const authoritativeFacts = authoritativeVerifiedFacts(row, currentBlackboard);
        const spec = CampaignSpecSchema.parse(JSON.parse(row.spec_json));
        const checkpoints = await this.deps.checkpointRepo.listByCampaign(tx, campaignId);
        const runnerUps: BestCandidate[] = [];
        for (const cpRow of checkpoints) {
          if (cpRow.target_call_id === targetCallId) {
            continue;
          }
          const cp = CallCheckpointSchema.parse(JSON.parse(cpRow.checkpoint_json));
          if (Object.keys(cp.facts).length === 0) {
            continue;
          }
          const evalResult = evaluateConstraints(cp.facts, spec.hard_constraints);
          if (!evalResult.satisfied) {
            continue;
          }
          runnerUps.push({
            target_call_id: cp.target_call_id,
            target_name: cp.target_name,
            score: scoreCandidate(cp.facts, spec.ranking_rules),
            facts: cp.facts,
            updated_at: cp.updated_at,
          });
        }
        runnerUps.sort((a, b) => b.score - a.score);
        const runnerUp = runnerUps[0] ?? null;

        const nextBlackboard = buildSharedBlackboard({
          campaignId,
          status: "ACTIVE",
          blackboardVersion: row.blackboard_version + 1,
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

        let seq = await this.nextSeq(tx, campaignId);
        const expiredEvent: CoordinatorEvent = {
          type: "LOCK_EXPIRED",
          campaign_id: campaignId,
          target_call_id: targetCallId,
          lease_token: leaseToken,
          blackboard_version: nextBlackboard.blackboard_version,
          best_candidate: nextBlackboard.best_candidate,
          occurred_at: nowIso,
        };
        await this.appendEvent(tx, campaignId, seq, expiredEvent);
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
          await this.appendEvent(tx, campaignId, seq, callbackEvent);
          this.deps.eventBus.publish(callbackEvent);
        }
        this.deps.eventBus.publishBlackboard(nextBlackboard);
        return nextBlackboard;
      });
    });
  }

  private async dialTargetsInParallel(
    campaignId: string,
    targets: CampaignSpec["targets"],
    twilioGateway: TwilioGateway,
    publicBaseUrl: string,
    fromNumber: string,
  ): Promise<void> {
    await Promise.all(
      targets.map(async (target) => {
        const targetCallId = `${campaignId}:${target.id}`;
        const statusCallbackUrl = `${publicBaseUrl}/v1/twilio/status?campaignId=${encodeURIComponent(campaignId)}&targetCallId=${encodeURIComponent(targetCallId)}`;
        const twimlUrl = `${publicBaseUrl}/v1/twilio/twiml/conference?conferenceName=${encodeURIComponent(targetCallId)}`;
        const aiTwimlUrl = `${publicBaseUrl}/v1/twilio/twiml/ai-participant?campaignId=${encodeURIComponent(campaignId)}&targetCallId=${encodeURIComponent(targetCallId)}`;
        await twilioGateway.dialConferenceTarget({
          to: target.phone,
          from: fromNumber,
          conferenceName: targetCallId,
          statusCallbackUrl,
          twimlUrl,
        });
        await twilioGateway.attachAiParticipant({
          conferenceName: targetCallId,
          from: fromNumber,
          twimlUrl: aiTwimlUrl,
          statusCallbackUrl,
        });
      }),
    );
  }

  public async emitEvent(event: CoordinatorEvent): Promise<void> {
    await this.deps.mailbox.enqueue(event.campaign_id, async () => {
      await this.deps.db.transaction(async (tx) => {
        const seq = await this.nextSeq(tx, event.campaign_id);
        await this.appendEvent(tx, event.campaign_id, seq, event);
      });
      this.deps.eventBus.publish(event);
    });
  }

  public async applyVerifiedUserFacts(
    campaignId: string,
    facts: Record<string, unknown>,
  ): Promise<void> {
    await this.deps.mailbox.enqueue(campaignId, async () => {
      const nowIso = this.deps.clock.now().toISOString();
      let bbEvent: CoordinatorEvent | null = null;

      const updatedBlackboard = await this.deps.db.transaction(async (tx) => {
        const existingRow = await this.requireCampaignRow(tx, campaignId);
        const currentBlackboard = SharedBlackboardSchema.parse(
          JSON.parse(existingRow.blackboard_json),
        );
        const existingVerified = authoritativeVerifiedFacts(existingRow, currentBlackboard);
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

        const seq = await this.nextSeq(tx, campaignId);
        bbEvent = {
          type: "BLACKBOARD_UPDATED",
          campaign_id: campaignId,
          blackboard_version: nextVersion,
          directive: nextBlackboard.directive,
          best_candidate: nextBlackboard.best_candidate,
          occurred_at: nowIso,
        };
        await this.appendEvent(tx, campaignId, seq, bbEvent);

        await this.deps.campaignRepo.updateBlackboardAndStatus(tx, {
          campaignId,
          status: nextBlackboard.status,
          blackboardVersion: nextVersion,
          blackboardJson: JSON.stringify(nextBlackboard),
          verifiedUserFacts: mergedVerified,
          updatedAtIso: nowIso,
        });

        return nextBlackboard;
      });

      if (bbEvent !== null) {
        this.deps.eventBus.publish(bbEvent);
      }
      this.deps.eventBus.publishBlackboard(updatedBlackboard);
    });
  }

  public async checkpointAwaitingUserInfo(params: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly missingFactKeys: readonly string[];
  }): Promise<void> {
    await this.deps.mailbox.enqueue(params.campaignId, async () => {
      const nowIso = this.deps.clock.now().toISOString();
      let cpEvent: CoordinatorEvent | null = null;

      await this.deps.db.transaction(async (tx) => {
        const cpRow = await this.deps.checkpointRepo.findById(tx, params.targetCallId);
        if (cpRow === null) {
          throw new InvalidTransitionError(
            `Unknown target_call_id ${params.targetCallId} for campaign ${params.campaignId}`,
          );
        }
        const checkpoint = CallCheckpointSchema.parse(JSON.parse(cpRow.checkpoint_json));
        const resumeAnchor = checkpoint.resume_anchor ?? {
          turn_index: 0,
          summary: `Awaiting user info: ${params.missingFactKeys.join(", ")}`,
          captured_at: nowIso,
        };
        const nextCheckpoint: CallCheckpoint = {
          ...checkpoint,
          status: "AWAITING_USER_INFO",
          resume_anchor: resumeAnchor,
          updated_at: nowIso,
        };

        await this.deps.checkpointRepo.upsert(tx, {
          ...cpRow,
          status: "AWAITING_USER_INFO",
          checkpoint_json: JSON.stringify(nextCheckpoint),
          updated_at: nowIso,
        });

        const seq = await this.nextSeq(tx, params.campaignId);
        const event: CoordinatorEvent = {
          type: "CALL_CHECKPOINTED",
          campaign_id: params.campaignId,
          target_call_id: params.targetCallId,
          status: "AWAITING_USER_INFO",
          resume_anchor: resumeAnchor,
          occurred_at: nowIso,
        };
        cpEvent = event;
        await this.appendEvent(tx, params.campaignId, seq, event);
      });

      if (cpEvent !== null) {
        this.deps.eventBus.publish(cpEvent);
      }
    });
  }

  public async getBlackboard(campaignId: string): Promise<SharedBlackboard> {
    return this.deps.db.transaction(async (tx) => {
      const row = await this.requireCampaignRow(tx, campaignId);
      return SharedBlackboardSchema.parse(JSON.parse(row.blackboard_json));
    });
  }

  public async replayCampaign(campaignId: string): Promise<ReplayedCampaignState> {
    return this.deps.db.transaction(async (tx) => {
      const rows = await this.deps.eventLogRepo.listByCampaign(tx, campaignId, 0);
      if (rows.length === 0) {
        throw new CampaignNotFoundError(campaignId);
      }
      return this.deps.replayer.replay(rows);
    });
  }

  private async requireCampaignRow(tx: DbTransaction, campaignId: string): Promise<CampaignRow> {
    const row = await this.deps.campaignRepo.findById(tx, campaignId);
    if (row === null) {
      throw new CampaignNotFoundError(campaignId);
    }
    return row;
  }

  private async nextSeq(tx: DbTransaction, campaignId: string): Promise<number> {
    return this.deps.eventLogRepo.nextSeq(tx, campaignId);
  }

  private async appendEvent(
    tx: DbTransaction,
    campaignId: string,
    seq: number,
    event: CoordinatorEvent,
  ): Promise<void> {
    await this.deps.eventLogRepo.append(tx, {
      campaign_id: campaignId,
      seq,
      event_type: event.type,
      payload_json: JSON.stringify(event),
      occurred_at: event.occurred_at,
    });
  }
}
