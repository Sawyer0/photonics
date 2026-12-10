import type {
  CallCheckpoint,
  CampaignSpec,
  CoordinatorEvent,
  NearMissSummary,
  SharedBlackboard,
} from '@swarm-voice/contracts';
import type { SwarmClient } from '@swarm-voice/sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { UI_STRINGS } from '../strings';
import { applyCoordinatorEvent } from './swarm-stream-reducer';
import type {
  HitlPrompt,
  SwarmStreamProjection,
  TranscriptLine,
} from './swarm-stream-reducer';
export type { HitlPrompt, TranscriptLine } from './swarm-stream-reducer';

export interface SwarmStreamState {
  readonly blackboard: SharedBlackboard | null;
  readonly spec: CampaignSpec | null;
  readonly calls: readonly CallCheckpoint[];
  readonly pendingHitl: readonly HitlPrompt[];
  readonly nearMisses: readonly NearMissSummary[];
  readonly events: readonly CoordinatorEvent[];
  readonly transcriptsByCall: Readonly<Record<string, readonly TranscriptLine[]>>;
  readonly connected: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
}

const MAX_TIMELINE_EVENTS = 200;

const EMPTY_PROJECTION: SwarmStreamProjection = {
  blackboard: null,
  calls: [],
  pendingHitl: [],
  transcriptsByCall: {},
};

export function useSwarmStream(
  client: SwarmClient | null,
  campaignId: string | null,
): SwarmStreamState {
  const [projection, setProjection] = useState<SwarmStreamProjection>(EMPTY_PROJECTION);
  const [spec, setSpec] = useState<CampaignSpec | null>(null);
  const [nearMisses, setNearMisses] = useState<readonly NearMissSummary[]>([]);
  const [events, setEvents] = useState<readonly CoordinatorEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeCampaignIdRef = useRef<string | null>(campaignId);
  const wsEventCountRef = useRef<number>(0);
  activeCampaignIdRef.current = campaignId;

  const refresh = useCallback(async () => {
    if (client === null || campaignId === null) {
      return;
    }
    const requestCampaignId = campaignId;
    const eventCountBeforeFetch = wsEventCountRef.current;
    try {
      const snapshot = await client.getSwarm(requestCampaignId);
      if (
        activeCampaignIdRef.current !== requestCampaignId ||
        wsEventCountRef.current > eventCountBeforeFetch
      ) {
        return;
      }
      setSpec(snapshot.spec);
      setNearMisses(snapshot.near_misses);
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
      setProjection((prev) => ({
        blackboard: snapshot.blackboard,
        calls: snapshot.calls,
        pendingHitl: Array.from(pendingByHash.values()),
        transcriptsByCall: prev.transcriptsByCall,
      }));
      setError(null);
    } catch (err: unknown) {
      if (activeCampaignIdRef.current === requestCampaignId) {
        setError(err instanceof Error ? err.message : UI_STRINGS.errors.loadSwarmStatus);
      }
    }
  }, [client, campaignId]);

  useEffect(() => {
    wsEventCountRef.current = 0;
    if (client === null || campaignId === null) {
      setProjection(EMPTY_PROJECTION);
      setSpec(null);
      setNearMisses([]);
      setEvents([]);
      setConnected(false);
      return;
    }

    let cancelled = false;
    const handle = client.subscribe(campaignId);

    const onEvent = (event: CoordinatorEvent) => {
      if (cancelled) {
        return;
      }
      wsEventCountRef.current += 1;
      setEvents((prev) => [event, ...prev].slice(0, MAX_TIMELINE_EVENTS));
      if (event.type === 'CAMPAIGN_NO_EXACT_MATCH') {
        setNearMisses(event.near_misses);
      }
      setProjection((prev) => applyCoordinatorEvent(prev, event));
    };

    const onError = (err: Error) => {
      if (!cancelled) {
        setError(err.message);
        setConnected(false);
      }
    };

    const onCompleted = () => {
      if (!cancelled) {
        setConnected(false);
      }
    };

    handle.on('event', onEvent);
    handle.on('error', onError);
    handle.on('completed', onCompleted);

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
          setError(err instanceof Error ? err.message : UI_STRINGS.errors.wsConnectionFailed);
          setConnected(false);
        }
      });

    return () => {
      cancelled = true;
      handle.off('event', onEvent);
      handle.off('error', onError);
      handle.off('completed', onCompleted);
      handle.close();
      setConnected(false);
    };
  }, [client, campaignId, refresh]);

  return {
    blackboard: projection.blackboard,
    spec,
    calls: projection.calls,
    pendingHitl: projection.pendingHitl,
    nearMisses,
    events,
    transcriptsByCall: projection.transcriptsByCall,
    connected,
    error,
    refresh,
  };
}
