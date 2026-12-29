import { useState, type FormEvent } from 'react';
import type { CheckinRound, Dispatcher, DispatcherShiftState } from '@swarm-voice/contracts';
import { Moon, Sun } from 'lucide-react';
import { formatInitials } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export type DeskTab = 'queue' | 'round' | 'drivers' | 'lines' | 'followups';

export interface DeskHeaderProps {
  readonly activeTab: DeskTab;
  readonly onTabChange: (tab: DeskTab) => void;
  readonly queueCount: number;
  readonly linesCount: number;
  readonly followupsCount?: number;
  readonly activeRound: CheckinRound | null;
  readonly liveCallCount?: number;
  readonly dispatchers: readonly Dispatcher[];
  readonly activeDispatcher: Dispatcher | null;
  readonly busy: boolean;
  readonly theme: 'light' | 'dark';
  readonly onToggleTheme: () => void;
  readonly onClockIn: (displayName: string) => Promise<boolean>;
  readonly onToggleShift: (dispatcherId: string, state: DispatcherShiftState) => void;
  readonly walkthroughActive?: boolean;
  readonly walkthroughTarget?: 'dispatchers' | 'main';
  readonly onToggleWalkthrough?: () => void;
}

const TAB_ITEMS: readonly { readonly id: DeskTab; readonly label: string }[] = [
  { id: 'drivers', label: UI_STRINGS.deskTabDrivers },
  { id: 'round', label: UI_STRINGS.deskTabRound },
  { id: 'queue', label: UI_STRINGS.deskTabQueue },
  { id: 'followups', label: UI_STRINGS.deskTabFollowups },
  { id: 'lines', label: UI_STRINGS.deskTabLines },
];

export function DeskHeader({
  activeTab,
  onTabChange,
  queueCount,
  linesCount,
  followupsCount = 0,
  activeRound,
  liveCallCount,
  dispatchers,
  activeDispatcher,
  busy,
  theme,
  onToggleTheme,
  onClockIn,
  onToggleShift,
  walkthroughActive = false,
  walkthroughTarget,
  onToggleWalkthrough,
}: DeskHeaderProps) {
  const [nameDraft, setNameDraft] = useState('');

  const highlightTabs = walkthroughActive && walkthroughTarget !== 'dispatchers';
  const onShiftCount = dispatchers.filter((d) => d.shift_state === 'ON_SHIFT').length;
  const activeOnShift = activeDispatcher?.shift_state === 'ON_SHIFT';

  const handleClockIn = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = nameDraft.trim();
    if (trimmed.length === 0) return;
    void onClockIn(trimmed).then((ok) => {
      if (ok) {
        setNameDraft('');
      }
    });
  };

  return (
    <header className="flex flex-col gap-4 border-b border-line bg-panel px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <img
            src="/photonics-logo.svg"
            alt=""
            aria-hidden="true"
            width={36}
            height={36}
            className="h-9 w-9 shrink-0 rounded-sm"
          />
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold leading-tight tracking-tight text-ink">
              {UI_STRINGS.deskTitle}
            </h1>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-muted">
              {(() => {
                const count = liveCallCount ?? activeRound?.targets.length ?? 0;
                const isLive = activeRound !== null && count > 0;
                return (
                  <>
                    <span
                      aria-hidden="true"
                      className={
                        isLive
                          ? 'desk-live-dot h-1.5 w-1.5 shrink-0 rounded-full bg-ok'
                          : 'h-1.5 w-1.5 shrink-0 rounded-full bg-ink-muted'
                      }
                    />
                    <span className="truncate tabular-nums">
                      {isLive ? UI_STRINGS.deskRoundActiveCount(count) : UI_STRINGS.deskRoundIdle}
                    </span>
                  </>
                );
              })()}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div data-tour-target="dispatchers" className="flex items-center gap-2">
            {activeDispatcher !== null ? (
              <>
                <div className="inline-flex h-8 items-center gap-2 rounded-sm border border-line bg-panel px-2.5 text-xs font-medium text-ink">
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-quiet text-[10px] font-semibold text-accent">
                    {formatInitials(activeDispatcher.display_name)}
                  </span>
                  <span className="max-w-[140px] truncate">
                    {activeDispatcher.display_name}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={activeOnShift}
                  onClick={() => {
                    onToggleShift(
                      activeDispatcher.id,
                      activeOnShift ? 'OFF_SHIFT' : 'ON_SHIFT',
                    );
                  }}
                  className={
                    activeOnShift
                      ? 'desk-btn inline-flex h-8 items-center gap-1.5 rounded-sm bg-danger-soft px-2.5 text-xs font-medium text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50'
                      : 'desk-btn inline-flex h-8 items-center gap-1.5 rounded-sm bg-accent px-2.5 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50'
                  }
                >
                  <span
                    aria-hidden="true"
                    className={
                      activeOnShift
                        ? 'h-1.5 w-1.5 rounded-full bg-danger'
                        : 'h-1.5 w-1.5 rounded-full bg-on-accent/70'
                    }
                  />
                  <span>{activeOnShift ? UI_STRINGS.deskClockOut : UI_STRINGS.deskClockIn}</span>
                </button>
              </>
            ) : (
              <form onSubmit={handleClockIn} className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={nameDraft}
                  onChange={(event) => setNameDraft(event.target.value)}
                  placeholder={UI_STRINGS.deskEmployeeNamePlaceholder}
                  aria-label={UI_STRINGS.deskEmployeeNameLabel}
                  className="desk-input h-8 w-36 rounded-sm border border-line bg-canvas px-2.5 text-xs text-ink placeholder:text-ink-muted sm:w-44"
                />
                <button
                  type="submit"
                  disabled={busy || nameDraft.trim().length === 0}
                  className="desk-btn inline-flex h-8 shrink-0 items-center rounded-sm bg-accent px-3 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {UI_STRINGS.deskClockIn}
                </button>
              </form>
            )}
          </div>

          {onToggleWalkthrough && !walkthroughActive ? (
            <button
              type="button"
              onClick={onToggleWalkthrough}
              className="desk-btn inline-flex h-8 items-center rounded-sm border border-line bg-panel px-2.5 text-xs font-medium text-ink-2 hover:bg-raised hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {UI_STRINGS.deskTourButton}
            </button>
          ) : null}

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={UI_STRINGS.deskThemeToggleLabel}
            className="desk-btn flex h-8 w-8 items-center justify-center rounded-sm border border-line bg-panel text-ink-2 hover:bg-raised hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {theme === 'dark' ? (
              <Sun aria-hidden="true" size={15} strokeWidth={1.75} />
            ) : (
              <Moon aria-hidden="true" size={15} strokeWidth={1.75} />
            )}
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-4 pt-1">
        <div
          role="tablist"
          aria-label={UI_STRINGS.deskTitle}
          className={
            highlightTabs
              ? 'relative z-50 inline-flex gap-1 rounded-sm bg-raised p-1'
              : 'inline-flex gap-1 rounded-sm bg-raised p-1'
          }
        >
          {TAB_ITEMS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => {
                  onTabChange(tab.id);
                }}
                className={
                  isActive
                    ? highlightTabs
                      ? 'desk-btn inline-flex items-center gap-1.5 rounded-sm bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent'
                      : 'desk-btn desk-seg-active inline-flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent'
                    : 'desk-btn inline-flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-xs font-medium text-ink-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent'
                }
              >
                <span>{tab.label}</span>
                {tab.id === 'queue' && queueCount > 0 ? (
                  <span className="rounded-full bg-accent-quiet px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-accent">
                    {queueCount}
                  </span>
                ) : null}
                {tab.id === 'followups' && followupsCount > 0 ? (
                  <span className="rounded-full bg-warning-soft px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-warning">
                    {followupsCount}
                  </span>
                ) : null}
                {tab.id === 'lines' && linesCount > 0 ? (
                  <span className="rounded-full bg-accent-quiet px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-accent">
                    {linesCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <span className="hidden text-xs tabular-nums text-ink-muted sm:inline">
          {UI_STRINGS.deskOnShiftCount(onShiftCount)}
        </span>
      </div>
    </header>
  );
}
