import type {
  BestCandidate,
  CallStatus,
  CampaignSpec,
  CampaignStatus,
  LockState,
  NearMissSummary,
  ResumeAnchor,
} from "@swarm-voice/contracts";

export interface ReplayedCallState {
  readonly target_call_id: string;
  readonly status: CallStatus;
  readonly facts: Readonly<Record<string, unknown>>;
  readonly caveats: readonly string[];
  readonly resume_anchor: ResumeAnchor | null;
  readonly callback_at: string | null;
}

export interface ReplayedPendingTimer {
  readonly timer_type:
    | "CAMPAIGN_EXPIRE"
    | "COMMIT_LEASE_EXPIRE"
    | "CALLBACK_DUE"
    | "FAN_IN_BARRIER"
    | "HITL_RING_TIMEOUT"
    | "REMOTE_HOLD_TIMEOUT";
  readonly fire_at: string;
  readonly target_call_id?: string;
}

export interface ReplayedCampaignState {
  readonly campaign_id: string;
  readonly spec: CampaignSpec;
  readonly status: CampaignStatus;
  readonly blackboard_version: number;
  readonly last_seq: number;
  readonly best_candidate: BestCandidate | null;
  readonly near_misses: readonly NearMissSummary[];
  readonly lock_state: LockState;
  readonly verified_user_facts: Readonly<Record<string, unknown>>;
  readonly calls: ReadonlyMap<string, ReplayedCallState>;
  readonly pending_timers: readonly ReplayedPendingTimer[];
  readonly winner_call_id: string | null;
  readonly updated_at: string;
}

export interface MutableReplayState {
  campaign_id: string;
  spec: CampaignSpec | null;
  status: CampaignStatus;
  blackboard_version: number;
  last_seq: number;
  best_candidate: BestCandidate | null;
  near_misses: readonly NearMissSummary[];
  lock_state: LockState;
  verified_user_facts: Record<string, unknown>;
  calls: Map<string, ReplayedCallState>;
  pending_timers: ReplayedPendingTimer[];
  winner_call_id: string | null;
  updated_at: string;
}

export function upsertCall(
  state: MutableReplayState,
  targetCallId: string,
  patch: Partial<Omit<ReplayedCallState, "target_call_id">>,
): void {
  const existing = state.calls.get(targetCallId);
  state.calls.set(targetCallId, {
    target_call_id: targetCallId,
    status: patch.status ?? existing?.status ?? "IN_PROGRESS",
    facts: patch.facts ?? existing?.facts ?? {},
    caveats: patch.caveats ?? existing?.caveats ?? [],
    resume_anchor:
      patch.resume_anchor !== undefined ? patch.resume_anchor : (existing?.resume_anchor ?? null),
    callback_at:
      patch.callback_at !== undefined ? patch.callback_at : (existing?.callback_at ?? null),
  });
}
