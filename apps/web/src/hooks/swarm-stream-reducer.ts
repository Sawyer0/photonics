import type {
  CallCheckpoint,
  CoordinatorEvent,
  SharedBlackboard,
} from '@swarm-voice/contracts';
import { assertNever } from '../lib/formatters';

export interface HitlPrompt {
  readonly factKeyHash: string;
  readonly targetCallId: string;
  readonly missingFactKeys: readonly string[];
  readonly occurredAt: string;
}

export interface TranscriptLine {
  readonly speaker: 'AI' | 'COUNTERPARTY' | 'USER';
  readonly text: string;
  readonly isFinal: boolean;
  readonly occurredAt: string;
}

export interface SwarmStreamProjection {
  readonly blackboard: SharedBlackboard | null;
  readonly calls: readonly CallCheckpoint[];
  readonly pendingHitl: readonly HitlPrompt[];
  readonly transcriptsByCall: Readonly<Record<string, readonly TranscriptLine[]>>;
}

export function applyCoordinatorEvent(
  previous: SwarmStreamProjection,
  event: CoordinatorEvent,
): SwarmStreamProjection {
  switch (event.type) {
    case 'CAMPAIGN_CREATED':
      return previous;
    case 'BLACKBOARD_UPDATED': {
      if (previous.blackboard === null) {
        return previous;
      }
      const answeredKeys = new Set(Object.keys(previous.blackboard.verified_user_facts));
      const pendingHitl = previous.pendingHitl.filter((item) =>
        item.missingFactKeys.some((key) => !answeredKeys.has(key)),
      );
      return {
        ...previous,
        pendingHitl,
        blackboard: {
          ...previous.blackboard,
          blackboard_version: event.blackboard_version,
          directive: event.directive,
          best_candidate: event.best_candidate,
          updated_at: event.occurred_at,
        },
      };
    }
    case 'TRANSCRIPT_DELTA': {
      const existing = previous.transcriptsByCall[event.target_call_id] ?? [];
      const nextLine: TranscriptLine = {
        speaker: event.speaker,
        text: event.text,
        isFinal: event.is_final,
        occurredAt: event.occurred_at,
      };
      return {
        ...previous,
        transcriptsByCall: {
          ...previous.transcriptsByCall,
          [event.target_call_id]: [...existing.slice(-19), nextLine],
        },
      };
    }
    case 'FACT_REPORTED': {
      const calls = previous.calls.map((call) =>
        call.target_call_id === event.target_call_id
          ? {
              ...call,
              facts: {
                ...call.facts,
                [event.fact_key]: event.fact_value,
              },
              updated_at: event.occurred_at,
            }
          : call,
      );
      return { ...previous, calls };
    }
    case 'FACT_CHANGED': {
      const calls = previous.calls.map((call) => {
        if (call.target_call_id !== event.target_call_id) {
          return call;
        }
        const facts: Record<string, unknown> = { ...call.facts };
        if (event.fact_value === null) {
          delete facts[event.fact_key];
        } else {
          facts[event.fact_key] = event.fact_value;
        }
        return {
          ...call,
          facts,
          ...(event.caveats !== undefined ? { caveats: event.caveats } : {}),
          updated_at: event.occurred_at,
        };
      });
      return { ...previous, calls };
    }
    case 'LOCK_GRANTED': {
      if (previous.blackboard === null) {
        return previous;
      }
      return {
        ...previous,
        blackboard: {
          ...previous.blackboard,
          status: 'LOCKED',
          blackboard_version: event.blackboard_version,
          lock_state: {
            status: 'LOCKED',
            holder_call_id: event.target_call_id,
            lease_token: event.lease_token,
            lock_expires_at: event.lock_expires_at,
          },
          updated_at: event.occurred_at,
        },
      };
    }
    case 'LOCK_RENEWED': {
      if (previous.blackboard === null) {
        return previous;
      }
      return {
        ...previous,
        blackboard: {
          ...previous.blackboard,
          blackboard_version: event.blackboard_version,
          lock_state: {
            status: 'LOCKED',
            holder_call_id: event.target_call_id,
            lease_token: event.lease_token,
            lock_expires_at: event.lock_expires_at,
          },
          updated_at: event.occurred_at,
        },
      };
    }
    case 'LOCK_RELEASED': {
      if (previous.blackboard === null) {
        return previous;
      }
      return {
        ...previous,
        blackboard: {
          ...previous.blackboard,
          status: 'ACTIVE',
          blackboard_version: event.blackboard_version,
          best_candidate:
            event.best_candidate !== undefined
              ? event.best_candidate
              : previous.blackboard.best_candidate,
          lock_state: { status: 'UNLOCKED' },
          updated_at: event.occurred_at,
        },
      };
    }
    case 'REMOTE_HOLD_STARTED':
    case 'REMOTE_HOLD_RESUMED': {
      const nextStatus: CallCheckpoint['status'] =
        event.type === 'REMOTE_HOLD_STARTED' ? 'ON_REMOTE_HOLD' : 'IN_PROGRESS';
      const calls: readonly CallCheckpoint[] = previous.calls.map((call) =>
        call.target_call_id === event.target_call_id
          ? { ...call, status: nextStatus, updated_at: event.occurred_at }
          : call,
      );
      return { ...previous, calls };
    }
    case 'TARGET_OPTED_OUT': {
      const calls: readonly CallCheckpoint[] = previous.calls.map((call) =>
        call.target_call_id === event.target_call_id
          ? { ...call, status: 'DECLINED', updated_at: event.occurred_at }
          : call,
      );
      return { ...previous, calls };
    }
    case 'CAMPAIGN_NO_EXACT_MATCH':
      return previous;
    case 'LOCK_EXPIRED': {
      if (previous.blackboard === null) {
        return previous;
      }
      return {
        ...previous,
        blackboard: {
          ...previous.blackboard,
          status: 'ACTIVE',
          blackboard_version:
            event.blackboard_version ?? previous.blackboard.blackboard_version,
          best_candidate:
            event.best_candidate !== undefined
              ? event.best_candidate
              : previous.blackboard.best_candidate,
          lock_state: { status: 'UNLOCKED' },
          updated_at: event.occurred_at,
        },
      };
    }
    case 'HITL_ESCALATED': {
      const alreadyExists = previous.pendingHitl.some(
        (item) => item.factKeyHash === event.fact_key_hash,
      );
      if (alreadyExists) {
        return previous;
      }
      return {
        ...previous,
        pendingHitl: [
          ...previous.pendingHitl,
          {
            factKeyHash: event.fact_key_hash,
            targetCallId: event.target_call_id,
            missingFactKeys: event.missing_fact_keys,
            occurredAt: event.occurred_at,
          },
        ],
      };
    }
    case 'HITL_RING_STARTED':
    case 'HANDOFF_ATTEMPTED':
    case 'HANDOFF_RESOLVED':
    case 'CALLBACK_SCHEDULED':
    case 'FAN_IN_BARRIER_SET':
      return previous;
    case 'CALL_CHECKPOINTED': {
      const calls = previous.calls.map((call) =>
        call.target_call_id === event.target_call_id
          ? {
              ...call,
              status: event.status,
              resume_anchor: event.resume_anchor,
              updated_at: event.occurred_at,
            }
          : call,
      );
      return { ...previous, calls };
    }
    case 'CAMPAIGN_COMPLETED': {
      if (previous.blackboard === null) {
        return previous;
      }
      return {
        ...previous,
        pendingHitl: [],
        blackboard: {
          ...previous.blackboard,
          status: event.status,
          blackboard_version:
            event.blackboard_version ?? previous.blackboard.blackboard_version,
          updated_at: event.occurred_at,
        },
      };
    }
    default:
      return assertNever(event);
  }
}
