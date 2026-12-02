import type {
  CallCheckpoint,
  CampaignSpec,
  CoordinatorEvent,
  SharedBlackboard,
} from '@swarm-voice/contracts';
import type { SwarmClient } from '@swarm-voice/sdk';
import { useCallback, useEffect, useState } from 'react';
import { applyCoordinatorEvent } from './swarm-stream-reducer';
import type { HitlPrompt, TranscriptLine } from './swarm-stream-reducer';
export type { HitlPrompt, TranscriptLine } from './swarm-stream-reducer';

export interface SwarmStreamState {
  readonly blackboard: SharedBlackboard | null;
  readonly spec: CampaignSpec | null;
  readonly calls: readonly CallCheckpoint[];
  readonly pendingHitl: readonly HitlPrompt[];
  readonly events: readonly CoordinatorEvent[];
  readonly transcriptsByCall: Readonly<Record<string, readonly TranscriptLine[]>>;
  readonly connected: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
}

const MAX_TIMELINE_EVENTS = 200;

export function useSwarmStream(
  client: SwarmClient | null,
  campaignId: string | null,
): SwarmStreamState {
  const [blackboard, setBlackboard] = useState<SharedBlackboard | null>(null);
  const [spec, setSpec] = useState<CampaignSpec | null>(null);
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
      setSpec(snapshot.spec);
      setCalls(snapshot.calls);
      setEvents(snapshot.events.slice(0, MAX_TIMELINE_EVENTS));
      const answeredKeys = new Set(Object.keys(snapshot.blackboard.verified_user_facts));
      const pendingByHash = new Map<string, HitlPrompt>();
      for (const event of snapshot.events) {
        if (event.type !== 'HITL_ESCALATED') {
          continue;
        }
        const missingFactKeys = event.missing_fact_keys.filter(
          (key) => !answeredKeys.has(key),
        );
        if (missingFactKeys.length > 0) {
          pendingByHash.set(event.fact_key_hash, {
            factKeyHash: event.fact_key_hash,
            targetCallId: event.target_call_id,
            missingFactKeys,
            occurredAt: event.occurred_at,
          });
        } else {
          pendingByHash.delete(event.fact_key_hash);
        }
      }
      setPendingHitl(Array.from(pendingByHash.values()));
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load swarm status');
    }
  }, [client, campaignId]);

  useEffect(() => {
    if (client === null || campaignId === null) {
      setBlackboard(null);
      setSpec(null);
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
    spec,
    calls,
    pendingHitl,
    events,
    transcriptsByCall,
    connected,
    error,
    refresh,
  };
}
