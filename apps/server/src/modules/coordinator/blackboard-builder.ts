import type {
  BestCandidate,
  CampaignStatus,
  DirectiveType,
  LockState,
  SharedBlackboard,
} from "@swarm-voice/contracts";

export type CallDirective =
  | "CONTINUE"
  | "BEAT_OFFER"
  | "HOLD_OFF_PENDING_LOCK"
  | "WIND_DOWN"
  | "CONFIRM_COMMIT";

export interface BlackboardProjectionInput {
  readonly campaignId: string;
  readonly status: CampaignStatus;
  readonly blackboardVersion: number;
  readonly bestCandidate: BestCandidate | null;
  readonly lockState: LockState;
  readonly verifiedUserFacts: Readonly<Record<string, unknown>>;
  readonly activeCallCount: number;
  readonly updatedAtIso: string;
}

export function deriveGlobalDirective(
  status: CampaignStatus,
  lockState: LockState,
  bestCandidate: BestCandidate | null,
): DirectiveType {
  if (status === "BOOKED" || status === "FAILED" || status === "CANCELLED") {
    return "CAMPAIGN_DONE";
  }
  if (status === "LOCKED" || lockState.status === "LOCKED") {
    return "COMMIT_LOCKED";
  }
  if (bestCandidate !== null) {
    return "PIVOT_NEGOTIATION";
  }
  return "CONTINUE";
}

export function deriveCallDirective(
  status: CampaignStatus,
  lockState: LockState,
  bestCandidate: BestCandidate | null,
  targetCallId: string,
): CallDirective {
  if (status === "BOOKED" || status === "FAILED" || status === "CANCELLED") {
    return "WIND_DOWN";
  }
  if (status === "LOCKED" || lockState.status === "LOCKED") {
    return lockState.holder_call_id === targetCallId
      ? "CONFIRM_COMMIT"
      : "HOLD_OFF_PENDING_LOCK";
  }
  if (bestCandidate !== null && bestCandidate.target_call_id !== targetCallId) {
    return "BEAT_OFFER";
  }
  return "CONTINUE";
}

export function estimateBlackboardTokens(blackboard: SharedBlackboard): number {
  const serialized = JSON.stringify(blackboard);
  return Math.ceil(serialized.length / 4);
}

export function buildSharedBlackboard(input: BlackboardProjectionInput): SharedBlackboard {
  const directive = deriveGlobalDirective(
    input.status,
    input.lockState,
    input.bestCandidate,
  );

  return {
    campaign_id: input.campaignId,
    status: input.status,
    blackboard_version: input.blackboardVersion,
    directive,
    best_candidate: input.bestCandidate,
    lock_state: input.lockState,
    verified_user_facts: { ...input.verifiedUserFacts },
    active_call_count: input.activeCallCount,
    updated_at: input.updatedAtIso,
  };
}
