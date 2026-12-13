import { UI_STRINGS } from '../strings';
import { useSwarmRoom } from '../hooks/use-swarm-room';
import { hasConfiguredApiKey } from '../lib/swarm-client';
import { ApiKeyForm } from './ApiKeyForm';
import { BlackboardHeader } from './BlackboardHeader';
import { BrowserLinePanel } from './BrowserLinePanel';
import { CampaignSwitcher } from './CampaignSwitcher';
import { CallCard } from './CallCard';
import { EventTimeline } from './EventTimeline';
import { FreightStatusStrip } from './FreightStatusStrip';
import { HitlInbox } from './HitlInbox';
import { LaunchBar } from './LaunchBar';
import { NearMissCard } from './NearMissCard';

/**
 * Workspace shell for a swarm: controls on the left rail, the live board in
 * the working canvas, and the HITL inbox plus timeline on the right rail.
 */
export function SwarmControlRoom() {
  const room = useSwarmRoom();
  const { stream } = room;

  return (
    <div className="flex min-h-[calc(100vh-3.25rem)] flex-col bg-canvas text-ink">
      <header className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-4 py-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-ink">{UI_STRINGS.appTitle}</h1>
          <p className="truncate text-xs text-ink-muted">{UI_STRINGS.appSubtitle}</p>
        </div>
        <div className="ml-auto">
          {hasConfiguredApiKey() ? null : (
            <ApiKeyForm
              apiKeyDraft={room.apiKeyDraft}
              apiKeyReady={room.apiKeyReady}
              onDraftChange={room.setApiKeyDraft}
              onSubmit={room.handleSaveApiKey}
            />
          )}
        </div>
      </header>

      {room.actionError !== null || stream.error !== null ? (
        <p
          role="status"
          aria-live="assertive"
          className="border-b border-danger/40 bg-danger/10 px-4 py-2 text-xs text-danger"
        >
          {room.actionError ?? stream.error}
        </p>
      ) : null}

      <div className="flex flex-1 flex-col lg:grid lg:grid-cols-[minmax(300px,360px)_minmax(0,1fr)_minmax(300px,360px)]">
        <aside
          aria-label={UI_STRINGS.launchSectionTitle}
          className="flex flex-col border-line lg:overflow-y-auto lg:border-r"
        >
          <div className="border-b border-line p-3">
            <LaunchBar disabled={!room.apiKeyReady} onLaunch={room.handleLaunch} />
          </div>
          <div className="border-b border-line p-3">
            <CampaignSwitcher
              client={room.client}
              selectedCampaignId={room.campaignId}
              onSelect={room.setCampaignId}
            />
          </div>
          <div className="p-3">
            <BrowserLinePanel
              lines={room.browserLines.lines}
              adding={room.browserLines.adding}
              apiKeyReady={room.apiKeyReady}
              onAddLine={() => {
                void room.browserLines.addLine(room.apiKey.trim());
              }}
              onAnswerLine={room.browserLines.answerLine}
              onToggleMute={room.browserLines.toggleMute}
              onHangupLine={room.browserLines.hangupLine}
            />
          </div>
        </aside>

        <main className="flex min-w-0 flex-col lg:overflow-y-auto">
          {stream.blackboard !== null ? (
            <div className="border-b border-line p-3">
              <BlackboardHeader
                blackboard={stream.blackboard}
                commitAuthority={stream.spec?.commit_authority ?? null}
                streamConnected={stream.connected}
                cancelling={room.cancelling}
                approving={room.approvingCandidate}
                onCancelSwarm={room.handleCancelSwarm}
                onApproveCandidate={room.handleApproveCandidate}
              />
            </div>
          ) : null}
          {stream.nearMisses.length > 0 ? (
            <div className="border-b border-line p-3">
              <NearMissCard
                nearMisses={stream.nearMisses}
                approvalEnabled={
                  stream.blackboard?.status === 'ACTIVE' &&
                  stream.spec !== null &&
                  stream.spec.fan_in_mode !== 'INFO_ONLY' &&
                  stream.spec.commit_authority !== 'READ_ONLY'
                }
                approvingCallId={room.approvingNearMissCallId}
                onApprove={room.handleApproveNearMiss}
              />
            </div>
          ) : null}
          <section className="flex-1 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
                {UI_STRINGS.callsSectionTitle}
              </h2>
              <FreightStatusStrip counts={room.freightCounts} />
            </div>
            {stream.calls.length === 0 ? (
              <p className="py-4 text-xs text-ink-muted">{UI_STRINGS.noCallsYet}</p>
            ) : (
              <div className="mt-2 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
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
                    takingOver={room.takingOverCallId === call.target_call_id}
                    onTakeover={room.handleTakeover}
                  />
                ))}
              </div>
            )}
          </section>
        </main>

        <aside
          aria-label={UI_STRINGS.hitlSectionTitle}
          className="border-line lg:overflow-y-auto lg:border-l"
        >
          <div className="border-b border-line p-3">
            <HitlInbox
              prompts={stream.pendingHitl}
              onSubmitFacts={room.handleSubmitFacts}
              loadStatusByCall={room.loadStatusByCall}
            />
          </div>
          <div className="p-3">
            <EventTimeline events={stream.events} />
          </div>
        </aside>
      </div>
    </div>
  );
}
