import { useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useBrowserLines, type BrowserLinesController } from '../hooks/use-browser-lines';
import { useDesk, type DeskController } from '../hooks/use-desk';
import { useTheme } from '../hooks/use-theme';
import { useDevPreviewDesk, usePreviewBrowserLines } from '../lib/dev-preview';
import { getStoredApiKey } from '../lib/swarm-client';
import { UI_STRINGS } from '../strings';
import { BrowserLinePanel } from './BrowserLinePanel';
import { DeskActiveCallsStrip, TERMINAL_CALL_STATUSES } from './DeskActiveCallsStrip';
import { DeskClockInScreen } from './DeskClockInScreen';
import { DeskFollowupsPanel } from './DeskFollowupsPanel';
import { DeskHeader, type DeskTab } from './DeskHeader';
import { DeskQueue } from './DeskQueue';
import { DeskRoundPanel } from './DeskRoundPanel';
import { DeskThreadPanel } from './DeskThreadPanel';
import { DeskWalkthroughBanner, WALKTHROUGH_STEPS } from './DeskWalkthroughBanner';
import { DriverRosterPanel } from './DriverRosterPanel';

export interface DeskViewModeProps {
  readonly walkthroughActive?: boolean;
  readonly initialDispatcherName?: string | null;
  readonly onClockInStartTour?: (displayName: string) => void;
  readonly onToggleWalkthrough?: () => void;
}

export function DeskView({
  walkthroughActive = false,
  onClockInStartTour,
  onToggleWalkthrough,
}: DeskViewModeProps) {
  const desk = useDesk();
  const browserLines = useBrowserLines();
  return (
    <DeskLayout
      desk={desk}
      browserLines={browserLines}
      walkthroughActive={walkthroughActive}
      {...(onClockInStartTour ? { onClockInStartTour } : {})}
      {...(onToggleWalkthrough ? { onToggleWalkthrough } : {})}
    />
  );
}

export function DeskPreviewView({
  walkthroughActive = false,
  initialDispatcherName = null,
  onToggleWalkthrough,
}: DeskViewModeProps) {
  const desk = useDevPreviewDesk(initialDispatcherName);
  const browserLines = usePreviewBrowserLines();
  return (
    <DeskLayout
      desk={desk}
      browserLines={browserLines}
      walkthroughActive={walkthroughActive}
      {...(onToggleWalkthrough ? { onToggleWalkthrough } : {})}
    />
  );
}

interface DeskLayoutProps {
  readonly desk: DeskController;
  readonly browserLines: BrowserLinesController;
  readonly walkthroughActive: boolean;
  readonly onClockInStartTour?: (displayName: string) => void;
  readonly onToggleWalkthrough?: () => void;
}

function DeskLayout({
  desk,
  browserLines,
  walkthroughActive,
  onClockInStartTour,
  onToggleWalkthrough,
}: DeskLayoutProps) {
  const { theme, toggleTheme } = useTheme();
  const [selectedTab, setSelectedTab] = useState<DeskTab | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [queueSidebarOpen, setQueueSidebarOpen] = useState(true);
  const [deselectedDriverIds, setDeselectedDriverIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );

  const items = desk.queue?.items ?? [];
  const walkthroughTab = walkthroughActive ? WALKTHROUGH_STEPS[stepIndex]?.tab : undefined;
  const activeTab: DeskTab =
    walkthroughTab ??
    selectedTab ??
    (items.length > 0 ? 'queue' : desk.drivers.length === 0 ? 'drivers' : 'round');
  const selectedDriverIds = desk.drivers
    .map((driver) => driver.id)
    .filter((id) => !deselectedDriverIds.has(id));

  const handleToggleDriver = (driverId: string) => {
    setDeselectedDriverIds((prev) => {
      const next = new Set(prev);
      if (next.has(driverId)) {
        next.delete(driverId);
      } else {
        next.add(driverId);
      }
      return next;
    });
  };

  const handleToggleAllDrivers = () => {
    const allSelected =
      desk.drivers.length > 0 && selectedDriverIds.length === desk.drivers.length;
    setDeselectedDriverIds(
      allSelected ? new Set(desk.drivers.map((driver) => driver.id)) : new Set<string>(),
    );
  };

  const handleTabChange = (tab: DeskTab) => {
    setSelectedTab(tab);
    setMobileDetailOpen(false);
    if (walkthroughActive) {
      const matchingStep = WALKTHROUGH_STEPS.findIndex((step) => step.tab === tab);
      if (matchingStep >= 0) {
        setStepIndex(matchingStep);
      }
    }
  };

  const handleStepChange = (nextIndex: number) => {
    const clamped = Math.max(0, Math.min(WALKTHROUGH_STEPS.length - 1, nextIndex));
    setStepIndex(clamped);
    const nextTab = WALKTHROUGH_STEPS[clamped]?.tab;
    if (nextTab !== undefined) {
      setSelectedTab(nextTab);
    }
    setMobileDetailOpen(false);
  };

  const handleSelectItem = (itemId: string) => {
    desk.selectItem(itemId);
    setMobileDetailOpen(true);
  };

  const handleStartRound = () => {
    void desk.startRound(desk.drivers.length > 0 ? selectedDriverIds : undefined).then((ok) => {
      if (ok) {
        setSelectedTab('queue');
      }
    });
  };

  const liveCallCount =
    desk.activeRound !== null
      ? desk.activeRound.targets.filter(
          (target) => !TERMINAL_CALL_STATUSES.has(target.call_status),
        ).length
      : 0;
  const pendingFollowupsCount = desk.followups.callbacks.filter(
    (item) => item.status === 'PENDING',
  ).length;

  if (!walkthroughActive && desk.restoringDispatcher) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas text-ink">
        <Loader2 aria-hidden="true" size={20} strokeWidth={1.75} className="animate-spin text-accent" />
      </div>
    );
  }

  if (!walkthroughActive && desk.activeDispatcher === null) {
    return (
      <DeskClockInScreen
        busy={desk.busy}
        wakingUp={desk.wakingUp}
        error={desk.error}
        onClockIn={async (displayName) => {
          const ok = await desk.createDispatcher(displayName);
          if (ok) {
            onClockInStartTour?.(displayName);
          }
          return ok;
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-canvas text-ink sm:flex sm:items-center sm:justify-center sm:p-6">
      <div className="w-full sm:max-w-5xl">
        <div className="desk-shell-surface flex flex-col overflow-hidden rounded-none border-x-0 border-t-0 sm:rounded-lg sm:border">
          <DeskHeader
            activeTab={activeTab}
            onTabChange={handleTabChange}
            queueCount={items.length + liveCallCount}
            linesCount={browserLines.lines.length}
            followupsCount={pendingFollowupsCount}
            activeRound={desk.activeRound}
            liveCallCount={liveCallCount}
            dispatchers={desk.dispatchers}
            activeDispatcher={desk.activeDispatcher}
            busy={desk.busy}
            theme={theme}
            onToggleTheme={toggleTheme}
            onClockIn={desk.createDispatcher}
            onToggleShift={(dispatcherId, state) => {
              if (state === 'OFF_SHIFT') {
                browserLines.clearLines();
              }
              void desk.toggleShift(dispatcherId, state);
            }}
            walkthroughActive={walkthroughActive}
            {...(walkthroughActive && WALKTHROUGH_STEPS[stepIndex] !== undefined
              ? { walkthroughTarget: WALKTHROUGH_STEPS[stepIndex].target }
              : {})}
            {...(onToggleWalkthrough ? { onToggleWalkthrough } : {})}
          />

          {walkthroughActive && onToggleWalkthrough ? (
            <DeskWalkthroughBanner
              stepIndex={stepIndex}
              onStepChange={handleStepChange}
              onExit={onToggleWalkthrough}
            />
          ) : null}

          {desk.wakingUp ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 border-b border-line bg-accent-quiet px-4 py-2.5 text-xs font-medium text-accent sm:px-6"
            >
              <Loader2 aria-hidden="true" size={14} strokeWidth={1.75} className="animate-spin" />
              <span>{UI_STRINGS.deskWakingUp}</span>
            </div>
          ) : desk.error !== null ? (
            <div
              role="status"
              aria-live="assertive"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-danger-soft px-4 py-2.5 text-xs font-medium text-danger sm:px-6"
            >
              <div className="flex items-center gap-2">
                <AlertCircle aria-hidden="true" size={14} strokeWidth={1.75} />
                <span>{desk.error}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  void desk.refresh();
                }}
                className="font-semibold underline outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {UI_STRINGS.deskRefresh}
              </button>
            </div>
          ) : null}

          <main
            data-tour-target="main"
            className="flex flex-1 flex-col overflow-y-auto bg-panel sm:h-[540px] sm:flex-none"
          >
            {activeTab === 'round' ? (
              <DeskRoundPanel
                activeRound={desk.activeRound}
                drivers={desk.drivers}
                selectedDriverIds={selectedDriverIds}
                busy={desk.busy}
                onToggleDriver={handleToggleDriver}
                onToggleAllDrivers={handleToggleAllDrivers}
                onStartRound={handleStartRound}
                onEndCall={(targetCallId) => {
                  void desk.endRoundCall(targetCallId);
                }}
                onOpenQueue={() => setSelectedTab('queue')}
              />
            ) : activeTab === 'followups' ? (
              <DeskFollowupsPanel
                followups={desk.followups}
                busy={desk.busy}
                onCancelCallback={(timerId) => {
                  void desk.cancelFollowupCallback(timerId);
                }}
              />
            ) : activeTab === 'lines' ? (
              <BrowserLinePanel
                lines={browserLines.lines}
                adding={browserLines.adding}
                apiKeyReady={true}
                onAddLine={() => {
                  void browserLines.addLine(getStoredApiKey());
                }}
                onAnswerLine={browserLines.answerLine}
                onToggleMute={browserLines.toggleMute}
                onHangupLine={browserLines.hangupLine}
                onRemoveLine={browserLines.removeLine}
              />
            ) : activeTab === 'drivers' ? (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-5 sm:p-6">
                <DriverRosterPanel
                  drivers={desk.drivers}
                  busy={desk.busy}
                  error={null}
                  onAdd={desk.addDriver}
                  onRemove={desk.removeDriver}
                />
              </div>
            ) : (
              <div className="flex flex-1 flex-col">
                {desk.activeRound !== null && liveCallCount > 0 ? (
                  <DeskActiveCallsStrip
                    key={desk.activeRound.id}
                    activeRound={desk.activeRound}
                    busy={desk.busy}
                    onEndCall={(targetCallId) => {
                      void desk.endRoundCall(targetCallId);
                    }}
                    onRelayToCalls={desk.relayToCalls}
                  />
                ) : null}

                {items.length === 0 ? (
                  liveCallCount > 0 ? (
                    <div className="flex flex-1 items-center justify-center px-6 py-8 text-center">
                      <p className="text-xs text-ink-muted">
                        {UI_STRINGS.deskEmptyQueueBody}
                      </p>
                    </div>
                  ) : (
                    <DeskQueue
                      items={items}
                      selectedItemId={desk.selectedItemId}
                      onSelect={handleSelectItem}
                      onStartRound={handleStartRound}
                      busy={desk.busy}
                    />
                  )
                ) : (
                  <div
                    className={
                      queueSidebarOpen
                        ? 'grid flex-1 lg:grid-cols-[minmax(280px,340px)_1fr]'
                        : 'grid flex-1 lg:grid-cols-1'
                    }
                  >
                    <div
                      className={`${mobileDetailOpen ? 'hidden' : 'block'} ${queueSidebarOpen ? 'lg:block' : 'lg:hidden'} border-line lg:border-r`}
                    >
                      <DeskQueue
                        items={items}
                        selectedItemId={desk.selectedItemId}
                        onSelect={handleSelectItem}
                        onStartRound={handleStartRound}
                        busy={desk.busy}
                      />
                    </div>
                    <div
                      className={`${mobileDetailOpen ? 'block' : 'hidden lg:block'} min-w-0`}
                    >
                      <DeskThreadPanel
                        key={desk.selectedItem?.id ?? 'none'}
                        item={desk.selectedItem}
                        messages={desk.thread}
                        canJoin={desk.canJoinSelected}
                        canLeave={desk.canLeaveSelected}
                        joined={desk.joinedItemId === desk.selectedItem?.id}
                        busy={desk.busy || desk.joinBusy}
                        onJoin={() => {
                          void desk.joinSelected();
                        }}
                        onLeave={() => {
                          void desk.leaveSelected();
                        }}
                        onPostNote={desk.reply}
                        sidebarCollapsed={!queueSidebarOpen}
                        onBack={() => {
                          if (
                            mobileDetailOpen &&
                            !window.matchMedia('(min-width: 1024px)').matches
                          ) {
                            setMobileDetailOpen(false);
                          } else {
                            setQueueSidebarOpen((prev) => !prev);
                          }
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
