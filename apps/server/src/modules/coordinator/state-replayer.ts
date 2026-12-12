import {
  CoordinatorEventSchema,
  type CoordinatorEvent,
} from "@swarm-voice/contracts";
import type { CampaignEventRow } from "../../infra/db/repositories/event-log.repo.js";
import { InvalidTransitionError } from "../../infra/errors.js";
import {
  upsertCall,
  type MutableReplayState,
  type ReplayedCallState,
  type ReplayedCampaignState,
  type ReplayedPendingTimer,
} from "./state-replayer-events.js";

export type {
  ReplayedCallState,
  ReplayedCampaignState,
  ReplayedPendingTimer,
};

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
      const nextFacts: Record<string, unknown> = { ...(existing?.facts ?? {}) };
      if (event.fact_value === null) {
        delete nextFacts[event.fact_key];
      } else {
        nextFacts[event.fact_key] = event.fact_value;
      }
      state.calls.set(event.target_call_id, {
        target_call_id: event.target_call_id,
        status: existing?.status ?? "IN_PROGRESS",
        facts: nextFacts,
        caveats: existing?.caveats ?? [],
        resume_anchor: existing?.resume_anchor ?? null,
        callback_at: existing?.callback_at ?? null,
      });
      return;
    }
    case "FACT_CHANGED": {
      const existing = state.calls.get(event.target_call_id);
      const nextFacts: Record<string, unknown> = { ...(existing?.facts ?? {}) };
      if (event.fact_value === null) {
        delete nextFacts[event.fact_key];
      } else {
        nextFacts[event.fact_key] = event.fact_value;
      }
      state.calls.set(event.target_call_id, {
        target_call_id: event.target_call_id,
        status: existing?.status ?? "IN_PROGRESS",
        facts: nextFacts,
        caveats: event.caveats ?? existing?.caveats ?? [],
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
        caveats: existing?.caveats ?? [],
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
        caveats: existing?.caveats ?? [],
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
    case "HITL_ESCALATED":
    case "HANDOFF_ATTEMPTED":
    case "HANDOFF_RESOLVED": {
      return;
    }
    case "LOCK_RENEWED": {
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
    case "LOCK_RELEASED": {
      state.status = "ACTIVE";
      state.blackboard_version = event.blackboard_version;
      state.lock_state = { status: "UNLOCKED" };
      if (event.best_candidate !== undefined) {
        state.best_candidate = event.best_candidate;
      }
      state.pending_timers = state.pending_timers.filter(
        (t) => t.timer_type !== "COMMIT_LEASE_EXPIRE",
      );
      return;
    }
    case "REMOTE_HOLD_STARTED": {
      upsertCall(state, event.target_call_id, { status: "ON_REMOTE_HOLD" });
      state.pending_timers = state.pending_timers.filter(
        (t) =>
          !(t.timer_type === "REMOTE_HOLD_TIMEOUT" && t.target_call_id === event.target_call_id),
      );
      state.pending_timers.push({
        timer_type: "REMOTE_HOLD_TIMEOUT",
        fire_at: event.expires_at,
        target_call_id: event.target_call_id,
      });
      return;
    }
    case "REMOTE_HOLD_RESUMED": {
      upsertCall(state, event.target_call_id, { status: "IN_PROGRESS" });
      state.pending_timers = state.pending_timers.filter(
        (t) =>
          !(t.timer_type === "REMOTE_HOLD_TIMEOUT" && t.target_call_id === event.target_call_id),
      );
      return;
    }
    case "TARGET_OPTED_OUT": {
      upsertCall(state, event.target_call_id, { status: "DECLINED", callback_at: null });
      state.pending_timers = state.pending_timers.filter(
        (t) => !(t.timer_type === "CALLBACK_DUE" && t.target_call_id === event.target_call_id),
      );
      return;
    }
    case "CAMPAIGN_NO_EXACT_MATCH": {
      state.blackboard_version = event.blackboard_version;
      state.near_misses = event.near_misses;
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
      near_misses: [],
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
      near_misses: state.near_misses,
      lock_state: state.lock_state,
      verified_user_facts: state.verified_user_facts,
      calls: state.calls,
      pending_timers: state.pending_timers,
      winner_call_id: state.winner_call_id,
      updated_at: state.updated_at,
    };
  }
}
