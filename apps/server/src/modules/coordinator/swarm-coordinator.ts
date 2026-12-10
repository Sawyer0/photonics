import type {
  CallCheckpoint,
  CampaignSpec,
  CallStatus,
  CoordinatorEvent,
  NearMissSummary,
  RecentCampaignSummary,
  SharedBlackboard,
} from "@swarm-voice/contracts";
import {
  buildCoordinatorComponents,
  type CoordinatorComponents,
} from "./coordinator-components.js";
import { EventAppender } from "./event-appender.js";
import type {
  EndCallInput,
  EnterRemoteHoldParams,
} from "./call-lifecycle-coordinator.js";
import type {
  RenewCommitLockParams,
  RenewCommitLockResult,
} from "./commit-lease-lifecycle.js";
import type {
  ReleaseCommitLockParams,
  ReleaseCommitLockResult,
} from "./commit-lease-release.js";
import type { PinVerificationResult } from "./pin-coordinator.js";
import type { ReplayedCampaignState } from "./state-replayer.js";
import type {
  ConfirmCommitParams,
  ReportFactParams,
  RequestCommitLockParams,
  RequestCommitLockResult,
  ScheduleCallbackParams,
  SwarmCoordinatorDeps,
} from "./coordinator-types.js";
export type {
  ConfirmCommitParams,
  ReportFactParams,
  RequestCommitLockParams,
  RequestCommitLockResult,
  ScheduleCallbackParams,
  SwarmCoordinatorDeps,
} from "./coordinator-types.js";

/**
 * Public coordinator facade. All behavior lives in the wired components from
 * `buildCoordinatorComponents`; this class only delegates.
 */
export class SwarmCoordinator {
  private readonly deps: SwarmCoordinatorDeps;
  private readonly c: CoordinatorComponents;
  private readonly eventAppender: EventAppender;
  public constructor(deps: SwarmCoordinatorDeps) {
    this.deps = deps;
    this.c = buildCoordinatorComponents(deps);
    this.eventAppender = new EventAppender(deps, this.c.campaignEventStore);
  }
  public async createCampaign(
    spec: CampaignSpec,
    idempotencyKey?: string,
    idempotencyInput?: unknown,
    pinHash?: string,
  ): Promise<SharedBlackboard> {
    return this.c.campaignCreation.createCampaign(
      spec,
      idempotencyKey,
      idempotencyInput,
      pinHash,
    );
  }
  public async reportFact(params: ReportFactParams): Promise<SharedBlackboard> {
    return this.c.candidateCoordinator.reportFact(params);
  }
  public async requestCommitLock(
    params: RequestCommitLockParams,
  ): Promise<RequestCommitLockResult> {
    return this.c.commitLockCoordinator.requestCommitLock(params);
  }
  public async confirmCommit(params: ConfirmCommitParams): Promise<SharedBlackboard> {
    return this.c.commitLockCoordinator.confirmCommit(params);
  }
  public async renewCommitLock(
    params: RenewCommitLockParams,
  ): Promise<RenewCommitLockResult> {
    return this.c.commitLeaseLifecycle.renewCommitLock(params);
  }
  public async releaseCommitLock(
    params: ReleaseCommitLockParams,
  ): Promise<ReleaseCommitLockResult> {
    return this.c.commitLeaseRelease.releaseCommitLock(params);
  }
  public async scheduleCallback(
    params: ScheduleCallbackParams,
  ): Promise<SharedBlackboard> {
    return this.c.callbackCoordinator.scheduleCallback(params);
  }
  public async cancelCampaign(
    campaignId: string,
    reason = "USER_CANCELLED",
    idempotencyKey?: string,
  ): Promise<SharedBlackboard> {
    return this.c.campaignCompletion.cancelCampaign(
      campaignId,
      reason,
      idempotencyKey,
    );
  }
  public async handleFanInBarrier(campaignId: string): Promise<SharedBlackboard> {
    return this.c.fanInCoordinator.handleFanInBarrier(campaignId);
  }
  public async completeInfoOnly(campaignId: string): Promise<SharedBlackboard> {
    return this.c.campaignCompletion.completeInfoOnly(campaignId);
  }
  public async expireCommitLease(
    campaignId: string,
    targetCallId: string,
    leaseToken: string,
  ): Promise<SharedBlackboard> {
    return this.c.commitLeaseRecovery.expireCommitLease(
      campaignId,
      targetCallId,
      leaseToken,
    );
  }
  public async emitEvent(event: CoordinatorEvent): Promise<void> {
    return this.eventAppender.emit(event);
  }
  public async applyVerifiedUserFacts(
    campaignId: string,
    facts: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<void> {
    return this.c.verifiedFactsCoordinator.applyVerifiedUserFacts(
      campaignId,
      facts,
      idempotencyKey,
    );
  }
  public async approveCandidate(
    campaignId: string,
    targetCallId: string,
    idempotencyKey?: string,
  ): Promise<SharedBlackboard> {
    return this.c.candidateCoordinator.approveCandidate(
      campaignId,
      targetCallId,
      idempotencyKey,
    );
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
    return this.c.callbackCoordinator.checkpointAwaitingUserInfo(params);
  }
  public async activateQueuedTargets(campaignId: string): Promise<void> {
    return this.c.callCheckpointCoordinator.activateQueuedTargets(campaignId);
  }
  public async dialScheduledCallback(
    campaignId: string,
    targetCallId: string,
  ): Promise<void> {
    return this.c.callCheckpointCoordinator.dialScheduledCallback(
      campaignId,
      targetCallId,
    );
  }
  public async getBlackboard(campaignId: string): Promise<SharedBlackboard> {
    return this.c.campaignQueries.getBlackboard(campaignId);
  }
  public async getCampaignSpec(campaignId: string): Promise<CampaignSpec> {
    return this.c.campaignQueries.getCampaignSpec(campaignId);
  }
  public async getCallCheckpoint(
    targetCallId: string,
  ): Promise<CallCheckpoint | undefined> {
    return this.c.campaignQueries.getCallCheckpoint(targetCallId);
  }
  public async listCallCheckpoints(
    campaignId: string,
  ): Promise<readonly CallCheckpoint[]> {
    return this.c.campaignQueries.listCallCheckpoints(campaignId);
  }
  public async listCampaignEvents(
    campaignId: string,
  ): Promise<readonly CoordinatorEvent[]> {
    return this.c.campaignQueries.listCampaignEvents(campaignId);
  }
  public async updateCallCheckpointStatus(
    campaignId: string,
    targetCallId: string,
    status: CallStatus,
    twilioCallSid?: string,
  ): Promise<void> {
    return this.c.callCheckpointCoordinator.updateCallCheckpointStatus(
      campaignId,
      targetCallId,
      status,
      twilioCallSid,
    );
  }
  public async listRecentCampaigns(
    limit = 20,
  ): Promise<readonly RecentCampaignSummary[]> {
    return this.c.campaignQueries.listRecentCampaigns(limit);
  }
  public async replayCampaign(
    campaignId: string,
  ): Promise<ReplayedCampaignState> {
    return this.c.campaignQueries.replayCampaign(campaignId);
  }
  public async listNearMisses(
    campaignId: string,
  ): Promise<readonly NearMissSummary[]> {
    return this.c.campaignQueries.listNearMisses(campaignId);
  }
  public async approveNearMiss(
    campaignId: string,
    targetCallId: string,
    field: string,
    key?: string,
  ): Promise<SharedBlackboard> {
    return this.c.candidateCoordinator.approveNearMiss(
      campaignId,
      targetCallId,
      field,
      key,
    );
  }
  public async verifyCampaignPin(
    campaignId: string,
    digest: string,
  ): Promise<PinVerificationResult> {
    return this.c.pinCoordinator.verifyDigest(campaignId, digest);
  }
  public async endCall(input: EndCallInput): Promise<void> {
    return this.c.callLifecycleCoordinator.endCall(input);
  }
  public async enterRemoteHold(
    input: EnterRemoteHoldParams,
  ): Promise<SharedBlackboard> {
    return (await this.c.callLifecycleCoordinator.enterRemoteHold(input))
      .blackboard;
  }
  public async resumeRemoteHold(
    id: string,
    callId: string,
  ): Promise<SharedBlackboard> {
    return (await this.c.callLifecycleCoordinator.resumeRemoteHold(id, callId))
      .blackboard;
  }
  public async expireRemoteHold(
    id: string,
    callId: string,
  ): Promise<SharedBlackboard> {
    return (await this.c.callLifecycleCoordinator.expireRemoteHold(id, callId))
      .blackboard;
  }
}
