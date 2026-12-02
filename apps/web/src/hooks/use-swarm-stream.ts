import type {
  CallCheckpoint,
  CoordinatorEvent,
  SharedBlackboard,
} from '@swarm-voice/contracts';
import type { SwarmClient } from '@swarm-voice/sdk';
import { useCallback, useEffect, useState } from 'react';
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

export interface SwarmStreamState {
  readonly blackboard: SharedBlackboard | null;
  readonly calls: readonly CallCheckpoint[];
  readonly pendingHitl: readonly HitlPrompt[];
  readonly events: readonly CoordinatorEvent[];
  readonly transcriptsByCall: Readonly<Record<string, readonly TranscriptLine[]>>;
  readonly connected: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
}

const MAX_TIMELINE_EVENTS = 200;

function applyCoordinatorEvent(
  prev: {
    blackboard: SharedBlackboard | null;
    calls: readonly CallCheckpoint[];
    pendingHitl: readonly HitlPrompt[];
    transcriptsByCall: Readonly<Record<string, readonly TranscriptLine[]>>;
  },
  event: CoordinatorEvent,
): {
  blackboard: SharedBlackboard | null;
  calls: readonly CallCheckpoint[];
  pendingHitl: readonly HitlPrompt[];
  transcriptsByCall: Readonly<Record<string, readonly TranscriptLine[]>>;
} {
  switch (event.type) {
    case 'CAMPAIGN_CREATED':
      return prev;
    case 'BLACKBOARD_UPDATED': {
      if (prev.blackboard === null) {
        return prev;
      }
      return {
        ...prev,
        blackboard: {
          ...prev.blackboard,
          blackboard_version: event.blackboard_version,
          directive: event.directive,
          best_candidate: event.best_candidate,
          updated_at: event.occurred_at,
        },
      };
    }
    case 'TRANSCRIPT_DELTA': {
      const existing = prev.transcriptsByCall[event.target_call_id] ?? [];
      const nextLine: TranscriptLine = {
        speaker: event.speaker,
        text: event.text,
        isFinal: event.is_final,
        occurredAt: event.occurred_at,
      };
      return {
        ...prev,
        transcriptsByCall: {
          ...prev.transcriptsByCall,
          [event.target_call_id]: [...existing.slice(-19), nextLine],
        },
      };
    }
    case 'FACT_REPORTED': {
      const calls = prev.calls.map((call) =>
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
      return { ...prev, calls };
    }
    case 'LOCK_GRANTED': {
      if (prev.blackboard === null) {
        return prev;
      }
      return {
        ...prev,
        blackboard: {
          ...prev.blackboard,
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
    case 'LOCK_EXPIRED': {
      if (prev.blackboard === null) {
        return prev;
      }
      return {
        ...prev,
        blackboard: {
          ...prev.blackboard,
          status: 'ACTIVE',
          blackboard_version:
            event.blackboard_version ?? prev.blackboard.blackboard_version,
          best_candidate:
            event.best_candidate !== undefined
              ? event.best_candidate
              : prev.blackboard.best_candidate,
          lock_state: { status: 'UNLOCKED' },
          updated_at: event.occurred_at,
        },
      };
    }
    case 'HITL_ESCALATED': {
      const alreadyExists = prev.pendingHitl.some(
        (item) => item.factKeyHash === event.fact_key_hash,
      );
      if (alreadyExists) {
        return prev;
      }
      return {
        ...prev,
        pendingHitl: [
          ...prev.pendingHitl,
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
    case 'CALLBACK_SCHEDULED':
    case 'FAN_IN_BARRIER_SET':
      return prev;
    case 'CALL_CHECKPOINTED': {
      const calls = prev.calls.map((call) =>
        call.target_call_id === event.target_call_id
          ? {
              ...call,
              status: event.status,
              resume_anchor: event.resume_anchor,
              updated_at: event.occurred_at,
            }
          : call,
      );
      return { ...prev, calls };
    }
    case 'CAMPAIGN_COMPLETED': {
      if (prev.blackboard === null) {
        return prev;
      }
      return {
        ...prev,
        blackboard: {
          ...prev.blackboard,
          status: event.status,
          blackboard_version:
            event.blackboard_version ?? prev.blackboard.blackboard_version,
          updated_at: event.occurred_at,
        },
      };
    }
    default:
      return assertNever(event);
  }
}

export function useSwarmStream(
  client: SwarmClient | null,
  campaignId: string | null,
): SwarmStreamState {
  const [blackboard, setBlackboard] = useState<SharedBlackboard | null>(null);
  const [calls, setCalls] = useState<readonly CallCheckpoint[]>([]);
  const [pendingHitl, setPendingHitl] = useState<readonly HitlPrompt[]>([]);
  const [events, setEvents] = useState<readonly CoordinatorEvent[]>([]);
  const [transcriptsByCall, setTranscriptsByCall] = useState<
    Readonly<Record<string, readonly TranscriptLine[]>>
  >({});
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (client === null || campaignId === null) {
      return;
    }
    try {
      const snapshot = await client.getSwarm(campaignId);
      setBlackboard(snapshot.blackboard);
      setCalls(snapshot.calls);
      const answeredKeys = new Set(Object.keys(snapshot.blackboard.verified_user_facts));
      setPendingHitl((prev) =>
        prev.filter((prompt) =>
          prompt.missingFactKeys.some((key) => !answeredKeys.has(key)),
        ),
      );
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load swarm status');
    }
  }, [client, campaignId]);

  useEffect(() => {
    if (client === null || campaignId === null) {
      setBlackboard(null);
      setCalls([]);
      setPendingHitl([]);
      setEvents([]);
      setTranscriptsByCall({});
      setConnected(false);
      return;
    }

    let cancelled = false;
    const handle = client.subscribe(campaignId);

    const onEvent = (event: CoordinatorEvent) => {
      if (cancelled) {
        return;
      }
      setEvents((prev) => [event, ...prev].slice(0, MAX_TIMELINE_EVENTS));
      setBlackboard((prevBb) => {
        const next = applyCoordinatorEvent(
          {
            blackboard: prevBb,
            calls,
            pendingHitl,
            transcriptsByCall,
          },
          event,
        );
        setCalls(next.calls);
        setPendingHitl(next.pendingHitl);
        setTranscriptsByCall(next.transcriptsByCall);
        return next.blackboard;
      });
    };

    const onError = (err: Error) => {
      if (!cancelled) {
        setError(err.message);
        setConnected(false);
      }
    };

    handle.on('event', onEvent);
    handle.on('error', onError);

    void refresh();
    void handle
      .connect()
      .then(() => {
        if (!cancelled) {
          setConnected(true);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'WebSocket connection failed');
          setConnected(false);
        }
      });

    return () => {
      cancelled = true;
      handle.off('event', onEvent);
      handle.off('error', onError);
      handle.close();
      setConnected(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, campaignId]);

  return {
    blackboard,
    calls,
    pendingHitl,
    events,
    transcriptsByCall,
    connected,
    error,
    refresh,
  };
}
