import {
  CoordinatorEventSchema,
  type BestCandidate,
  type CallStatus,
  type CampaignSpec,
  type CampaignStatus,
  type CoordinatorEvent,
  type LockState,
  type ResumeAnchor,
} from "@swarm-voice/contracts";
import type { CampaignEventRow } from "../../infra/db/repositories/event-log.repo.js";
import { InvalidTransitionError } from "../../infra/errors.js";

export interface ReplayedCallState {
  readonly target_call_id: string;
  readonly status: CallStatus;
  readonly facts: Readonly<Record<string, unknown>>;
  readonly resume_anchor: ResumeAnchor | null;
  readonly callback_at: string | null;
}

export interface ReplayedPendingTimer {
  readonly timer_type:
    | "CAMPAIGN_EXPIRE"
    | "COMMIT_LEASE_EXPIRE"
    | "CALLBACK_DUE"
    | "FAN_IN_BARRIER"
    | "HITL_RING_TIMEOUT";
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
  readonly lock_state: LockState;
  readonly verified_user_facts: Readonly<Record<string, unknown>>;
  readonly calls: ReadonlyMap<string, ReplayedCallState>;
  readonly pending_timers: readonly ReplayedPendingTimer[];
  readonly winner_call_id: string | null;
  readonly updated_at: string;
}

interface MutableReplayState {
  campaign_id: string;
  spec: CampaignSpec | null;
  status: CampaignStatus;
  blackboard_version: number;
  last_seq: number;
  best_candidate: BestCandidate | null;
  lock_state: LockState;
  verified_user_facts: Record<string, unknown>;
  calls: Map<string, ReplayedCallState>;
  pending_timers: ReplayedPendingTimer[];
  winner_call_id: string | null;
  updated_at: string;
}

function assertNever(value: never): never {
  throw new InvalidTransitionError(`Unhandled event type: ${JSON.stringify(value)}`);
}

function applyEvent(state: MutableReplayState, event: CoordinatorEvent, seq: number): void {
  state.last_seq = seq;
  state.updated_at = event.occurred_at;

  switch (event.type) {
    case "CAMPAIGN_CREATED": {
      state.campaign_id = event.campaign_id;
      state.spec = event.spec;
      state.status = "ACTIVE";
      state.verified_user_facts = { ...(event.spec.verified_user_facts ?? {}) };
      state.pending_timers.push({
        timer_type: "CAMPAIGN_EXPIRE",
        fire_at: event.expires_at,
      });
      return;
    }
    case "BLACKBOARD_UPDATED": {
      state.blackboard_version = event.blackboard_version;
      state.best_candidate = event.best_candidate;
      if (event.verified_user_facts !== undefined) {
        state.verified_user_facts = {
          ...state.verified_user_facts,
          ...event.verified_user_facts,
        };
      }
      return;
    }
    case "FACT_REPORTED": {
      const existing = state.calls.get(event.target_call_id);
      const nextFacts = {
        ...(existing?.facts ?? {}),
        [event.fact_key]: event.fact_value,
      };
      state.calls.set(event.target_call_id, {
        target_call_id: event.target_call_id,
        status: existing?.status ?? "IN_PROGRESS",
        facts: nextFacts,
        resume_anchor: existing?.resume_anchor ?? null,
        callback_at: existing?.callback_at ?? null,
      });
      return;
    }
    case "LOCK_GRANTED": {
      state.status = "LOCKED";
      state.blackboard_version = event.blackboard_version;
      state.lock_state = {
        status: "LOCKED",
        holder_call_id: event.target_call_id,
        lease_token: event.lease_token,
        lock_expires_at: event.lock_expires_at,
      };
      state.pending_timers = state.pending_timers.filter(
        (t) => t.timer_type !== "COMMIT_LEASE_EXPIRE",
      );
      state.pending_timers.push({
        timer_type: "COMMIT_LEASE_EXPIRE",
        fire_at: event.lock_expires_at,
        target_call_id: event.target_call_id,
      });
      return;
    }
    case "LOCK_EXPIRED": {
      state.status = "ACTIVE";
      if (event.blackboard_version !== undefined) {
        state.blackboard_version = event.blackboard_version;
      }
      if (event.best_candidate !== undefined) {
        state.best_candidate = event.best_candidate;
      }
      state.lock_state = { status: "UNLOCKED" };
      state.pending_timers = state.pending_timers.filter(
        (t) => t.timer_type !== "COMMIT_LEASE_EXPIRE",
      );
      return;
    }
    case "CALLBACK_SCHEDULED": {
      if (event.blackboard_version !== undefined) {
        state.blackboard_version = event.blackboard_version;
      }
      const existing = state.calls.get(event.target_call_id);
      state.calls.set(event.target_call_id, {
        target_call_id: event.target_call_id,
        status: "CALLBACK_SCHEDULED",
        facts: existing?.facts ?? {},
        resume_anchor: existing?.resume_anchor ?? null,
        callback_at: event.fire_at,
      });
      state.pending_timers.push({
        timer_type: "CALLBACK_DUE",
        fire_at: event.fire_at,
        target_call_id: event.target_call_id,
      });
      return;
    }
    case "FAN_IN_BARRIER_SET": {
      state.pending_timers.push({
        timer_type: "FAN_IN_BARRIER",
        fire_at: event.expires_at,
      });
      return;
    }
    case "HITL_RING_STARTED": {
      state.pending_timers.push({
        timer_type: "HITL_RING_TIMEOUT",
        fire_at: event.expires_at,
      });
      return;
    }
    case "CALL_CHECKPOINTED": {
      const existing = state.calls.get(event.target_call_id);
      state.calls.set(event.target_call_id, {
        target_call_id: event.target_call_id,
        status: event.status,
        facts: existing?.facts ?? {},
        resume_anchor: event.resume_anchor,
        callback_at: existing?.callback_at ?? null,
      });
      return;
    }
    case "CAMPAIGN_COMPLETED": {
      state.status = event.status;
      if (event.blackboard_version !== undefined) {
        state.blackboard_version = event.blackboard_version;
      }
      state.winner_call_id = event.winning_call_id;
      state.lock_state = { status: "UNLOCKED" };
      state.pending_timers = [];
      return;
    }
    case "TRANSCRIPT_DELTA":
    case "HITL_ESCALATED": {
      return;
    }
    default: {
      assertNever(event);
    }
  }
}

export class StateReplayer {
  public replay(rows: readonly CampaignEventRow[]): ReplayedCampaignState {
    if (rows.length === 0) {
      throw new InvalidTransitionError("Cannot replay campaign from empty event log");
    }

    const state: MutableReplayState = {
      campaign_id: "",
      spec: null,
      status: "PENDING",
      blackboard_version: 0,
      last_seq: 0,
      best_candidate: null,
      lock_state: { status: "UNLOCKED" },
      verified_user_facts: {},
      calls: new Map<string, ReplayedCallState>(),
      pending_timers: [],
      winner_call_id: null,
      updated_at: "",
    };

    for (const row of rows) {
      const parsedJson: unknown = JSON.parse(row.payload_json);
      const event = CoordinatorEventSchema.parse(parsedJson);
      applyEvent(state, event, row.seq);
    }

    if (state.spec === null) {
      throw new InvalidTransitionError("Campaign event log missing CAMPAIGN_CREATED event");
    }

    return {
      campaign_id: state.campaign_id,
      spec: state.spec,
      status: state.status,
      blackboard_version: state.blackboard_version,
      last_seq: state.last_seq,
      best_candidate: state.best_candidate,
      lock_state: state.lock_state,
      verified_user_facts: state.verified_user_facts,
      calls: state.calls,
      pending_timers: state.pending_timers,
      winner_call_id: state.winner_call_id,
      updated_at: state.updated_at,
    };
  }
}
