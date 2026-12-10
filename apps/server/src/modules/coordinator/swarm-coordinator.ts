import type { CallCheckpoint, CampaignSpec, CallStatus, CoordinatorEvent, NearMissSummary, RecentCampaignSummary, SharedBlackboard } from "@swarm-voice/contracts";
import { CallCheckpointCoordinator } from "./call-checkpoint-coordinator.js";
import { CallLifecycleCoordinator, type EndCallInput, type EnterRemoteHoldParams } from "./call-lifecycle-coordinator.js";
import { CallbackCoordinator } from "./callback-coordinator.js";
import { CampaignCompletion } from "./campaign-completion.js";
import { CampaignCreation } from "./campaign-creation.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import { CampaignQueries } from "./campaign-queries.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import { CandidateCoordinator } from "./candidate-coordinator.js";
import { CandidateEvaluator } from "./candidate-evaluator.js";
import {
  CommitLeaseLifecycle,
  type RenewCommitLockParams,
  type RenewCommitLockResult,
} from "./commit-lease-lifecycle.js";
import {
  CommitLeaseRelease,
  type ReleaseCommitLockParams,
  type ReleaseCommitLockResult,
} from "./commit-lease-release.js";
import { CommitLeaseRecovery } from "./commit-lease-recovery.js";
import { CommitLockCoordinator } from "./commit-lock-coordinator.js";
import { FanInCoordinator } from "./fan-in-coordinator.js";
import { PinCoordinator, type PinVerificationResult } from "./pin-coordinator.js";
import type { ReplayedCampaignState } from "./state-replayer.js";
import { TargetDialer } from "./target-dialer.js";
import type { DialTargetsParams } from "./target-dialer.js";
import { VerifiedFactsCoordinator } from "./verified-facts-coordinator.js";
import type { ConfirmCommitParams, ReportFactParams, RequestCommitLockParams, RequestCommitLockResult, ScheduleCallbackParams, SwarmCoordinatorDeps } from "./coordinator-types.js";
export type { ConfirmCommitParams, ReportFactParams, RequestCommitLockParams, RequestCommitLockResult, ScheduleCallbackParams, SwarmCoordinatorDeps } from "./coordinator-types.js";
const DEFAULT_CAMPAIGN_EXPIRE_SEC = 3600;
export class SwarmCoordinator {
  private readonly deps: SwarmCoordinatorDeps;
  private readonly campaignExpireSec: number;
  private readonly campaignStateStore: CampaignStateStore;
  private readonly campaignEventStore: CampaignEventStore;
  private readonly campaignQueries: CampaignQueries;
  private readonly campaignCreation: CampaignCreation;
  private readonly campaignCompletion: CampaignCompletion;
  private readonly callbackCoordinator: CallbackCoordinator;
  private readonly callCheckpointCoordinator: CallCheckpointCoordinator;
  private readonly candidateEvaluator: CandidateEvaluator;
  private readonly fanInCoordinator: FanInCoordinator;
  private readonly candidateCoordinator: CandidateCoordinator;
  private readonly commitLeaseRecovery: CommitLeaseRecovery;
  private readonly targetDialer: TargetDialer;
  private readonly verifiedFactsCoordinator: VerifiedFactsCoordinator;
  private readonly commitLockCoordinator: CommitLockCoordinator;
  private readonly commitLeaseLifecycle: CommitLeaseLifecycle;
  private readonly commitLeaseRelease: CommitLeaseRelease;
  private readonly callLifecycleCoordinator: CallLifecycleCoordinator;
  private readonly pinCoordinator: PinCoordinator;
  public constructor(deps: SwarmCoordinatorDeps) {
    this.deps = deps;
    this.campaignExpireSec = deps.campaignExpireSec ?? DEFAULT_CAMPAIGN_EXPIRE_SEC;
    this.campaignStateStore = new CampaignStateStore({
      db: deps.db,
      campaignRepo: deps.campaignRepo,
      checkpointRepo: deps.checkpointRepo,
    });
    this.campaignEventStore = new CampaignEventStore({
      eventLogRepo: deps.eventLogRepo,
    });
    this.campaignQueries = new CampaignQueries({
      ...deps,
      campaignStateStore: this.campaignStateStore,
    });
    this.candidateEvaluator = new CandidateEvaluator(deps.pluginRegistry);
    this.targetDialer = new TargetDialer({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
    });
    this.campaignCreation = new CampaignCreation({
      ...deps,
      campaignExpireSec: this.campaignExpireSec,
      campaignEventStore: this.campaignEventStore,
      dialTargets: (params: DialTargetsParams) =>
        this.targetDialer.dialTargetsInParallel(params),
    });
    this.campaignCompletion = new CampaignCompletion({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
    });
    this.callbackCoordinator = new CallbackCoordinator({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
    });
    this.callCheckpointCoordinator = new CallCheckpointCoordinator({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
      targetDialer: this.targetDialer,
      campaignExpireSec: this.campaignExpireSec,
      getCampaignSpec: (campaignId) =>
        this.campaignQueries.getCampaignSpec(campaignId),
      listCallCheckpoints: (campaignId) =>
        this.campaignQueries.listCallCheckpoints(campaignId),
      completeInfoOnly: (campaignId) =>
        this.campaignCompletion.completeInfoOnly(campaignId),
    });
    this.fanInCoordinator = new FanInCoordinator({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
      candidateEvaluator: this.candidateEvaluator,
    });
    this.candidateCoordinator = new CandidateCoordinator({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
      candidateEvaluator: this.candidateEvaluator,
    });
    this.commitLeaseRecovery = new CommitLeaseRecovery({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
      candidateEvaluator: this.candidateEvaluator,
    });
    this.verifiedFactsCoordinator = new VerifiedFactsCoordinator({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
      getBlackboard: (campaignId) => this.getBlackboard(campaignId),
      listCallCheckpoints: (campaignId) => this.listCallCheckpoints(campaignId),
      scheduleCallback: (params) =>
        this.callbackCoordinator.scheduleCallback(params),
    });
    this.commitLockCoordinator = new CommitLockCoordinator({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
    });
    this.commitLeaseLifecycle = new CommitLeaseLifecycle({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
    });
    this.commitLeaseRelease = new CommitLeaseRelease({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
      candidateEvaluator: this.candidateEvaluator,
    });
    this.callLifecycleCoordinator = new CallLifecycleCoordinator({
      ...deps,
      campaignEventStore: this.campaignEventStore,
      campaignStateStore: this.campaignStateStore,
      maxCallAttempts: deps.maxCallAttempts ?? 3,
      ...(deps.retryBaseSec !== undefined ? { retryBaseSec: deps.retryBaseSec } : {}),
      scheduleCallback: (params) =>
        this.callbackCoordinator.scheduleCallback(params),
    });
    this.pinCoordinator = new PinCoordinator({
      db: deps.db, campaignRepo: deps.campaignRepo,
    });
  }
  public async createCampaign(
    spec: CampaignSpec,
    idempotencyKey?: string,
    idempotencyInput?: unknown,
    pinHash?: string,
  ): Promise<SharedBlackboard> {
    return this.campaignCreation.createCampaign(spec, idempotencyKey, idempotencyInput, pinHash);
  }
  public async reportFact(params: ReportFactParams): Promise<SharedBlackboard> {
    return this.candidateCoordinator.reportFact(params);
  }
  public async requestCommitLock(params: RequestCommitLockParams): Promise<RequestCommitLockResult> {
    return this.commitLockCoordinator.requestCommitLock(params);
  }
  public async confirmCommit(params: ConfirmCommitParams): Promise<SharedBlackboard> {
    return this.commitLockCoordinator.confirmCommit(params);
  }
  public async renewCommitLock(params: RenewCommitLockParams): Promise<RenewCommitLockResult> {
    return this.commitLeaseLifecycle.renewCommitLock(params);
  }
  public async releaseCommitLock(params: ReleaseCommitLockParams): Promise<ReleaseCommitLockResult> {
    return this.commitLeaseRelease.releaseCommitLock(params);
  }
  public async scheduleCallback(params: ScheduleCallbackParams): Promise<SharedBlackboard> {
    return this.callbackCoordinator.scheduleCallback(params);
  }
  public async cancelCampaign(campaignId: string, reason: string = "USER_CANCELLED", idempotencyKey?: string): Promise<SharedBlackboard> {
    return this.campaignCompletion.cancelCampaign(campaignId, reason, idempotencyKey);
  }
  public async handleFanInBarrier(campaignId: string): Promise<SharedBlackboard> {
    return this.fanInCoordinator.handleFanInBarrier(campaignId);
  }
  public async completeInfoOnly(campaignId: string): Promise<SharedBlackboard> {
    return this.campaignCompletion.completeInfoOnly(campaignId);
  }
  public async expireCommitLease(campaignId: string, targetCallId: string, leaseToken: string): Promise<SharedBlackboard> {
    return this.commitLeaseRecovery.expireCommitLease(campaignId, targetCallId, leaseToken);
  }
  public async emitEvent(event: CoordinatorEvent): Promise<void> {
    await this.deps.commandProcessor.execute(
      { campaignId: event.campaign_id, commandType: "APPEND_COORDINATOR_EVENT", input: event },
      async () => {
        await this.deps.db.transaction(async (tx) => {
          const seq = await this.campaignEventStore.nextSeq(tx, event.campaign_id);
          await this.campaignEventStore.append(tx, event.campaign_id, seq, event);
        });
        this.deps.eventBus.publish(event);
      },
    );
  }
  public async applyVerifiedUserFacts(campaignId: string, facts: Record<string, unknown>, idempotencyKey?: string): Promise<void> {
    return this.verifiedFactsCoordinator.applyVerifiedUserFacts(campaignId, facts, idempotencyKey);
  }
  public async approveCandidate(campaignId: string, targetCallId: string, idempotencyKey?: string): Promise<SharedBlackboard> {
    return this.candidateCoordinator.approveCandidate(campaignId, targetCallId, idempotencyKey);
  }
  public async executeIdempotentAction<T>(
    params: {
      readonly campaignId: string;
      readonly commandType: string;
      readonly idempotencyKey: string;
      readonly input: unknown;
    },
    action: () => Promise<T>,
  ): Promise<T> {
    return this.deps.commandProcessor.execute(params, action);
  }
  public async checkpointAwaitingUserInfo(params: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly missingFactKeys: readonly string[];
  }): Promise<void> {
    return this.callbackCoordinator.checkpointAwaitingUserInfo(params);
  }
  public async activateQueuedTargets(campaignId: string): Promise<void> {
    return this.callCheckpointCoordinator.activateQueuedTargets(campaignId);
  }
  public async dialScheduledCallback(
    campaignId: string,
    targetCallId: string,
  ): Promise<void> {
    return this.callCheckpointCoordinator.dialScheduledCallback(
      campaignId,
      targetCallId,
    );
  }
  public async getBlackboard(campaignId: string): Promise<SharedBlackboard> {
    return this.campaignQueries.getBlackboard(campaignId);
  }
  public async getCampaignSpec(campaignId: string): Promise<CampaignSpec> {
    return this.campaignQueries.getCampaignSpec(campaignId);
  }
  public async getCallCheckpoint(targetCallId: string): Promise<CallCheckpoint | undefined> {
    return this.campaignQueries.getCallCheckpoint(targetCallId);
  }
  public async listCallCheckpoints(campaignId: string): Promise<readonly CallCheckpoint[]> {
    return this.campaignQueries.listCallCheckpoints(campaignId);
  }
  public async listCampaignEvents(campaignId: string): Promise<readonly CoordinatorEvent[]> {
    return this.campaignQueries.listCampaignEvents(campaignId);
  }
  public async updateCallCheckpointStatus(
    campaignId: string,
    targetCallId: string,
    status: CallStatus,
    twilioCallSid?: string,
  ): Promise<void> {
    return this.callCheckpointCoordinator.updateCallCheckpointStatus(
      campaignId,
      targetCallId,
      status,
      twilioCallSid,
    );
  }
  public async listRecentCampaigns(limit = 20): Promise<readonly RecentCampaignSummary[]> { return this.campaignQueries.listRecentCampaigns(limit); }
  public async replayCampaign(campaignId: string): Promise<ReplayedCampaignState> {
    return this.campaignQueries.replayCampaign(campaignId);
  }
  public async listNearMisses(campaignId: string): Promise<readonly NearMissSummary[]> {
    return this.campaignQueries.listNearMisses(campaignId);
  }
  public async approveNearMiss(campaignId: string, targetCallId: string, field: string, key?: string): Promise<SharedBlackboard> {
    return this.candidateCoordinator.approveNearMiss(campaignId, targetCallId, field, key);
  }
  public async verifyCampaignPin(campaignId: string, digest: string): Promise<PinVerificationResult> {
    return this.pinCoordinator.verifyDigest(campaignId, digest);
  }
  public async endCall(input: EndCallInput): Promise<void> {
    return this.callLifecycleCoordinator.endCall(input);
  }
  public async enterRemoteHold(input: EnterRemoteHoldParams): Promise<SharedBlackboard> {
    return (await this.callLifecycleCoordinator.enterRemoteHold(input)).blackboard;
  }
  public async resumeRemoteHold(id: string, callId: string): Promise<SharedBlackboard> {
    return (await this.callLifecycleCoordinator.resumeRemoteHold(id, callId)).blackboard;
  }
  public async expireRemoteHold(id: string, callId: string): Promise<SharedBlackboard> {
    return (await this.callLifecycleCoordinator.expireRemoteHold(id, callId)).blackboard;
  }
}