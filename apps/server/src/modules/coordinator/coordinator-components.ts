import { CallCheckpointCoordinator } from "./call-checkpoint-coordinator.js";
import {
  CallLifecycleCoordinator,
} from "./call-lifecycle-coordinator.js";
import { CallbackCoordinator } from "./callback-coordinator.js";
import { CampaignCompletion } from "./campaign-completion.js";
import { CampaignCreation } from "./campaign-creation.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import { CampaignQueries } from "./campaign-queries.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import { CandidateCoordinator } from "./candidate-coordinator.js";
import { CandidateEvaluator } from "./candidate-evaluator.js";
import { CommitLeaseLifecycle } from "./commit-lease-lifecycle.js";
import { CommitLeaseRelease } from "./commit-lease-release.js";
import { CommitLeaseRecovery } from "./commit-lease-recovery.js";
import { CommitLockCoordinator } from "./commit-lock-coordinator.js";
import { FanInCoordinator } from "./fan-in-coordinator.js";
import { PinCoordinator } from "./pin-coordinator.js";
import { TargetDialer } from "./target-dialer.js";
import { VerifiedFactsCoordinator } from "./verified-facts-coordinator.js";
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

export const DEFAULT_CAMPAIGN_EXPIRE_SEC = 3600;

export interface CoordinatorComponents {
  readonly campaignExpireSec: number;
  readonly campaignStateStore: CampaignStateStore;
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignQueries: CampaignQueries;
  readonly campaignCreation: CampaignCreation;
  readonly campaignCompletion: CampaignCompletion;
  readonly callbackCoordinator: CallbackCoordinator;
  readonly callCheckpointCoordinator: CallCheckpointCoordinator;
  readonly fanInCoordinator: FanInCoordinator;
  readonly candidateCoordinator: CandidateCoordinator;
  readonly commitLeaseRecovery: CommitLeaseRecovery;
  readonly verifiedFactsCoordinator: VerifiedFactsCoordinator;
  readonly commitLockCoordinator: CommitLockCoordinator;
  readonly commitLeaseLifecycle: CommitLeaseLifecycle;
  readonly commitLeaseRelease: CommitLeaseRelease;
  readonly callLifecycleCoordinator: CallLifecycleCoordinator;
  readonly pinCoordinator: PinCoordinator;
}

/**
 * Builds and wires the coordinator's collaborating components in dependency
 * order so `SwarmCoordinator` stays a thin, line-count-bounded facade.
 */
export function buildCoordinatorComponents(
  deps: SwarmCoordinatorDeps,
): CoordinatorComponents {
  const campaignExpireSec =
    deps.campaignExpireSec ?? DEFAULT_CAMPAIGN_EXPIRE_SEC;
  const campaignStateStore = new CampaignStateStore({
    db: deps.db,
    campaignRepo: deps.campaignRepo,
    checkpointRepo: deps.checkpointRepo,
  });
  const campaignEventStore = new CampaignEventStore({
    eventLogRepo: deps.eventLogRepo,
  });
  const campaignQueries = new CampaignQueries({
    ...deps,
    campaignStateStore,
  });
  const candidateEvaluator = new CandidateEvaluator(deps.pluginRegistry);
  const targetDialer = new TargetDialer({
    ...deps,
    campaignEventStore,
    campaignStateStore,
  });
  const campaignCreation = new CampaignCreation({
    ...deps,
    campaignExpireSec,
    campaignEventStore,
    dialTargets: (params) => targetDialer.dialTargetsInParallel(params),
  });
  const campaignCompletion = new CampaignCompletion({
    ...deps,
    campaignEventStore,
    campaignStateStore,
  });
  const callbackCoordinator = new CallbackCoordinator({
    ...deps,
    campaignEventStore,
    campaignStateStore,
  });
  const callCheckpointCoordinator = new CallCheckpointCoordinator({
    ...deps,
    campaignEventStore,
    campaignStateStore,
    targetDialer,
    campaignExpireSec,
    getCampaignSpec: (campaignId) => campaignQueries.getCampaignSpec(campaignId),
    listCallCheckpoints: (campaignId) =>
      campaignQueries.listCallCheckpoints(campaignId),
    completeInfoOnly: (campaignId) =>
      campaignCompletion.completeInfoOnly(campaignId),
  });
  const fanInCoordinator = new FanInCoordinator({
    ...deps,
    campaignEventStore,
    campaignStateStore,
    candidateEvaluator,
  });
  const candidateCoordinator = new CandidateCoordinator({
    ...deps,
    campaignEventStore,
    campaignStateStore,
    candidateEvaluator,
  });
  const commitLeaseRecovery = new CommitLeaseRecovery({
    ...deps,
    campaignEventStore,
    campaignStateStore,
    candidateEvaluator,
  });
  const verifiedFactsCoordinator = new VerifiedFactsCoordinator({
    ...deps,
    campaignEventStore,
    campaignStateStore,
    getBlackboard: (campaignId) => campaignQueries.getBlackboard(campaignId),
    listCallCheckpoints: (campaignId) =>
      campaignQueries.listCallCheckpoints(campaignId),
    scheduleCallback: (params) => callbackCoordinator.scheduleCallback(params),
  });
  const commitLockCoordinator = new CommitLockCoordinator({
    ...deps,
    campaignEventStore,
    campaignStateStore,
  });
  const commitLeaseLifecycle = new CommitLeaseLifecycle({
    ...deps,
    campaignEventStore,
    campaignStateStore,
  });
  const commitLeaseRelease = new CommitLeaseRelease({
    ...deps,
    campaignEventStore,
    campaignStateStore,
    candidateEvaluator,
  });
  const callLifecycleCoordinator = new CallLifecycleCoordinator({
    ...deps,
    campaignEventStore,
    campaignStateStore,
    maxCallAttempts: deps.maxCallAttempts ?? 3,
    ...(deps.retryBaseSec !== undefined
      ? { retryBaseSec: deps.retryBaseSec }
      : {}),
    scheduleCallback: (params) => callbackCoordinator.scheduleCallback(params),
  });
  const pinCoordinator = new PinCoordinator({
    db: deps.db,
    campaignRepo: deps.campaignRepo,
  });

  return {
    campaignExpireSec,
    campaignStateStore,
    campaignEventStore,
    campaignQueries,
    campaignCreation,
    campaignCompletion,
    callbackCoordinator,
    callCheckpointCoordinator,
    fanInCoordinator,
    candidateCoordinator,
    commitLeaseRecovery,
    verifiedFactsCoordinator,
    commitLockCoordinator,
    commitLeaseLifecycle,
    commitLeaseRelease,
    callLifecycleCoordinator,
    pinCoordinator,
  };
}
