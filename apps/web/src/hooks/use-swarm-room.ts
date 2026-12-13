import { useCallback, useMemo, useState, type FormEvent } from 'react';
import type { CreateSwarmRequest } from '@swarm-voice/contracts';
import { LoadStatusSchema, type LoadStatus } from '@swarm-voice/contracts';
import type { SwarmClient } from '@swarm-voice/sdk';
import { createSwarmClient, getStoredApiKey, isDemoAuthEnabled, saveStoredApiKey } from '../lib/swarm-client';
import { UI_STRINGS } from '../strings';
import { useBrowserLines, type BrowserLinesController } from './use-browser-lines';
import { useSwarmStream, type SwarmStreamState } from './use-swarm-stream';

export interface FreightCounts {
  readonly GREEN: number;
  readonly YELLOW: number;
  readonly RED: number;
}

export interface SwarmRoomController {
  readonly apiKey: string;
  readonly apiKeyDraft: string;
  readonly apiKeyReady: boolean;
  readonly setApiKeyDraft: (value: string) => void;
  readonly handleSaveApiKey: (event: FormEvent<HTMLFormElement>) => void;
  readonly client: SwarmClient | null;
  readonly campaignId: string | null;
  readonly setCampaignId: (campaignId: string) => void;
  readonly stream: SwarmStreamState;
  readonly browserLines: BrowserLinesController;
  readonly loadStatusByCall: Readonly<Record<string, LoadStatus>>;
  readonly freightCounts: FreightCounts | null;
  readonly cancelling: boolean;
  readonly takingOverCallId: string | null;
  readonly approvingCandidate: boolean;
  readonly approvingNearMissCallId: string | null;
  readonly actionError: string | null;
  readonly handleLaunch: (request: CreateSwarmRequest) => Promise<void>;
  readonly handleCancelSwarm: () => void;
  readonly handleTakeover: (callId: string) => void;
  readonly handleSubmitFacts: (facts: Record<string, unknown>) => Promise<void>;
  readonly handleApproveCandidate: (targetCallId: string) => void;
  readonly handleApproveNearMiss: (
    targetCallId: string,
    constraintField: string,
  ) => void;
}

/** All Control Room state and mutations, leaving the component to lay it out. */
export function useSwarmRoom(): SwarmRoomController {
  const [apiKey, setApiKey] = useState<string>(() => getStoredApiKey());
  const [apiKeyDraft, setApiKeyDraft] = useState<string>(() => getStoredApiKey());
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [takingOverCallId, setTakingOverCallId] = useState<string | null>(null);
  const [approvingCandidate, setApprovingCandidate] = useState(false);
  const [approvingNearMissCallId, setApprovingNearMissCallId] = useState<
    string | null
  >(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const client = useMemo(() => {
    const key = apiKey.trim();
    return key.length > 0 || isDemoAuthEnabled()
      ? createSwarmClient(key)
      : null;
  }, [apiKey]);
  const stream = useSwarmStream(client, campaignId);
  const browserLines = useBrowserLines();

  const loadStatusByCall = useMemo(() => {
    const statuses: Record<string, LoadStatus> = {};
    for (const call of stream.calls) {
      const parsed = LoadStatusSchema.safeParse(call.facts['load_status']);
      if (parsed.success) {
        statuses[call.target_call_id] = parsed.data;
      }
    }
    return statuses;
  }, [stream.calls]);

  const freightCounts = useMemo<FreightCounts | null>(() => {
    const values = Object.values(loadStatusByCall);
    if (values.length === 0) {
      return null;
    }
    return {
      GREEN: values.filter((status) => status === 'GREEN').length,
      YELLOW: values.filter((status) => status === 'YELLOW').length,
      RED: values.filter((status) => status === 'RED').length,
    };
  }, [loadStatusByCall]);

  const handleSaveApiKey = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = apiKeyDraft.trim();
    saveStoredApiKey(trimmed);
    setApiKey(trimmed);
  };

  const handleLaunch = useCallback(
    async (request: CreateSwarmRequest) => {
      if (client === null) {
        return;
      }
      setActionError(null);
      const created = await client.createSwarm(request);
      setCampaignId(created.campaign_id);
    },
    [client],
  );

  const handleCancelSwarm = useCallback(() => {
    if (client === null || campaignId === null) {
      return;
    }
    setCancelling(true);
    setActionError(null);
    void client
      .cancelSwarm(campaignId)
      .then(() => stream.refresh())
      .catch((err: unknown) => {
        setActionError(
          err instanceof Error ? err.message : UI_STRINGS.cancelSwarmFailedError,
        );
      })
      .finally(() => {
        setCancelling(false);
      });
  }, [client, campaignId, stream]);

  const handleTakeover = useCallback(
    (callId: string) => {
      if (client === null || campaignId === null) {
        return;
      }
      setTakingOverCallId(callId);
      setActionError(null);
      void client
        .takeoverCall(campaignId, callId)
        .then(() => stream.refresh())
        .catch((err: unknown) => {
          setActionError(
            err instanceof Error ? err.message : UI_STRINGS.takeoverCallFailedError,
          );
        })
        .finally(() => {
          setTakingOverCallId(null);
        });
    },
    [client, campaignId, stream],
  );

  const handleSubmitFacts = useCallback(
    async (facts: Record<string, unknown>) => {
      if (client === null || campaignId === null) {
        return;
      }
      await client.injectFacts(campaignId, { facts, source: 'USER_UI' });
      await stream.refresh();
    },
    [client, campaignId, stream],
  );

  const handleApproveCandidate = useCallback(
    (targetCallId: string) => {
      if (client === null || campaignId === null) {
        return;
      }
      setApprovingCandidate(true);
      setActionError(null);
      void client
        .approveCandidate(campaignId, targetCallId)
        .then(() => stream.refresh())
        .catch((err: unknown) => {
          setActionError(
            err instanceof Error
              ? err.message
              : UI_STRINGS.approveCandidateFailedError,
          );
        })
        .finally(() => {
          setApprovingCandidate(false);
        });
    },
    [client, campaignId, stream],
  );

  const handleApproveNearMiss = useCallback(
    (targetCallId: string, constraintField: string) => {
      if (client === null || campaignId === null) {
        return;
      }
      setApprovingNearMissCallId(targetCallId);
      setActionError(null);
      void client
        .approveNearMiss(campaignId, targetCallId, constraintField)
        .then(() => stream.refresh())
        .catch((err: unknown) => {
          setActionError(
            err instanceof Error ? err.message : UI_STRINGS.nearMissApproveFailedError,
          );
        })
        .finally(() => {
          setApprovingNearMissCallId(null);
        });
    },
    [client, campaignId, stream],
  );

  return {
    apiKey,
    apiKeyDraft,
    apiKeyReady: apiKey.trim().length > 0 || isDemoAuthEnabled(),
    setApiKeyDraft,
    handleSaveApiKey,
    client,
    campaignId,
    setCampaignId,
    stream,
    browserLines,
    loadStatusByCall,
    freightCounts,
    cancelling,
    takingOverCallId,
    approvingCandidate,
    approvingNearMissCallId,
    actionError,
    handleLaunch,
    handleCancelSwarm,
    handleTakeover,
    handleSubmitFacts,
    handleApproveCandidate,
    handleApproveNearMiss,
  };
}
