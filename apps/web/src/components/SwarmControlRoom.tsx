import type { CreateSwarmRequest } from '@swarm-voice/contracts';
import { LoadStatusSchema, type LoadStatus } from '@swarm-voice/contracts';
import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { useBrowserLines } from '../hooks/use-browser-lines';
import { useSwarmStream } from '../hooks/use-swarm-stream';
import { loadStatusBadgeClass } from '../lib/formatters';
import {
  createSwarmClient,
  getStoredApiKey,
  saveStoredApiKey,
} from '../lib/swarm-client';
import { UI_STRINGS } from '../strings';
import { BlackboardHeader } from './BlackboardHeader';
import { BrowserLinePanel } from './BrowserLinePanel';
import { CampaignSwitcher } from './CampaignSwitcher';
import { CallCard } from './CallCard';
import { EventTimeline } from './EventTimeline';
import { HitlInbox } from './HitlInbox';
import { LaunchBar } from './LaunchBar';
import { NearMissCard } from './NearMissCard';

export function SwarmControlRoom() {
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

  const client = useMemo(
    () => (apiKey.trim().length > 0 ? createSwarmClient(apiKey.trim()) : null),
    [apiKey],
  );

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

  const freightCounts = useMemo(() => {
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
            err instanceof Error ? err.message : UI_STRINGS.approveCandidateFailedError,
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
            err instanceof Error
              ? err.message
              : UI_STRINGS.nearMissApproveFailedError,
          );
        })
        .finally(() => {
          setApprovingNearMissCallId(null);
        });
    },
    [client, campaignId, stream],
  );

  const apiKeyReady = apiKey.trim().length > 0;

  return (
    <div className="min-h-screen bg-surface-canvas text-ink-primary">
      <header className="border-b border-surface-muted bg-surface-panel px-4 py-4">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-lg font-bold text-ink-primary">
              {UI_STRINGS.appTitle}
            </h1>
            <p className="text-xs text-ink-secondary">{UI_STRINGS.appSubtitle}</p>
          </div>

          <form onSubmit={handleSaveApiKey} className="flex items-end gap-2">
            <div>
              <label
                htmlFor="swarm-api-key"
                className="mb-1 block text-xs font-medium text-ink-secondary"
              >
                {UI_STRINGS.apiKeyLabel}
              </label>
              <input
                id="swarm-api-key"
                type="password"
                value={apiKeyDraft}
                onChange={(e) => setApiKeyDraft(e.target.value)}
                placeholder={UI_STRINGS.apiKeyPlaceholder}
                className="w-56 rounded-lg border border-surface-muted bg-surface-canvas px-3 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent-primary"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg border border-surface-muted bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-surface-muted focus:outline-none focus:ring-2 focus:ring-accent-primary"
            >
              {UI_STRINGS.apiKeySave}
            </button>
            {apiKeyReady ? (
              <span className="rounded bg-status-active/20 px-2 py-1 text-xs font-semibold text-status-active">
                {UI_STRINGS.apiKeySavedBadge}
              </span>
            ) : null}
          </form>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 p-4">
        {!apiKeyReady ? (
          <p
            role="status"
            aria-live="polite"
            className="rounded-lg border border-status-locked/40 bg-status-locked/10 px-3 py-2 text-xs text-status-locked"
          >
            {UI_STRINGS.apiKeyMissingWarning}
          </p>
        ) : null}

        {actionError !== null || stream.error !== null ? (
          <p
            role="status"
            aria-live="assertive"
            className="rounded-lg border border-status-danger/40 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
          >
            {actionError ?? stream.error}
          </p>
        ) : null}

        <LaunchBar disabled={!apiKeyReady} onLaunch={handleLaunch} />

        <CampaignSwitcher
          client={client}
          selectedCampaignId={campaignId}
          onSelect={setCampaignId}
        />

        <BrowserLinePanel
          lines={browserLines.lines}
          adding={browserLines.adding}
          apiKeyReady={apiKeyReady}
          onAddLine={() => {
            void browserLines.addLine(apiKey.trim());
          }}
          onAnswerLine={browserLines.answerLine}
          onToggleMute={browserLines.toggleMute}
          onHangupLine={browserLines.hangupLine}
        />

        <BlackboardHeader
          blackboard={stream.blackboard}
          commitAuthority={stream.spec?.commit_authority ?? null}
          streamConnected={stream.connected}
          cancelling={cancelling}
          approving={approvingCandidate}
          onCancelSwarm={handleCancelSwarm}
          onApproveCandidate={handleApproveCandidate}
        />

        <NearMissCard
          nearMisses={stream.nearMisses}
          approvalEnabled={
            stream.blackboard?.status === 'ACTIVE' &&
            stream.spec !== null &&
            stream.spec.fan_in_mode !== 'INFO_ONLY' &&
            stream.spec.commit_authority !== 'READ_ONLY'
          }
          approvingCallId={approvingNearMissCallId}
          onApprove={handleApproveNearMiss}
        />

        <div className="grid gap-4 lg:grid-cols-12">
          <section className="space-y-3 lg:col-span-8">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
              {UI_STRINGS.callsSectionTitle}
            </h2>
            {freightCounts !== null ? (
              <div
                role="status"
                aria-live="polite"
                className="flex flex-wrap items-center gap-2 rounded-xl border border-surface-muted bg-surface-panel px-3 py-2"
              >
                <span className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                  {UI_STRINGS.freightBoardTitle}
                </span>
                {(['GREEN', 'YELLOW', 'RED'] as const).map((status) => (
                  <span
                    key={status}
                    className={`rounded px-2 py-0.5 text-xs font-semibold ${loadStatusBadgeClass(status)}`}
                  >
                    {status} {freightCounts[status]}
                  </span>
                ))}
              </div>
            ) : null}
            {stream.calls.length === 0 ? (
              <p className="rounded-xl border border-surface-muted bg-surface-panel p-4 text-xs text-ink-muted">
                {UI_STRINGS.noCallsYet}
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {stream.calls.map((call) => (
                  <CallCard
                    key={call.target_call_id}
                    call={call}
                    isLockHolder={
                      stream.blackboard?.lock_state.holder_call_id ===
                      call.target_call_id
                    }
                    transcripts={
                      stream.transcriptsByCall[call.target_call_id] ?? []
                    }
                    takingOver={takingOverCallId === call.target_call_id}
                    onTakeover={handleTakeover}
                  />
                ))}
              </div>
            )}
          </section>

          <aside className="space-y-4 lg:col-span-4">
            <HitlInbox
              prompts={stream.pendingHitl}
              onSubmitFacts={handleSubmitFacts}
              loadStatusByCall={loadStatusByCall}
            />
            <EventTimeline events={stream.events} />
          </aside>
        </div>
      </main>
    </div>
  );
}
