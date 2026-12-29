import { useState, type FormEvent } from 'react';
import type { CheckinRound, Dispatcher, DispatcherShiftState } from '@swarm-voice/contracts';
import { ChevronDown, Moon, Plus, Radio, Sun } from 'lucide-react';
import { formatInitials } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export type DeskTab = 'queue' | 'round' | 'drivers' | 'lines';

export interface DeskHeaderProps {
  readonly activeTab: DeskTab;
  readonly onTabChange: (tab: DeskTab) => void;
  readonly queueCount: number;
  readonly linesCount: number;
  readonly activeRound: CheckinRound | null;
  readonly dispatchers: readonly Dispatcher[];
  readonly activeDispatcher: Dispatcher | null;
  readonly busy: boolean;
  readonly theme: 'light' | 'dark';
  readonly onToggleTheme: () => void;
  readonly onSelectDispatcher: (dispatcherId: string) => void;
  readonly onCreateDispatcher: (displayName: string) => Promise<void>;
  readonly onToggleShift: (dispatcherId: string, state: DispatcherShiftState) => void;
  readonly walkthroughActive?: boolean;
  readonly walkthroughTarget?: 'dispatchers' | 'main';
  readonly onToggleWalkthrough?: () => void;
}

const TAB_ITEMS: readonly { readonly id: DeskTab; readonly label: string }[] = [
  { id: 'drivers', label: UI_STRINGS.deskTabDrivers },
  { id: 'round', label: UI_STRINGS.deskTabRound },
  { id: 'lines', label: UI_STRINGS.deskTabLines },
  { id: 'queue', label: UI_STRINGS.deskTabQueue },
];

export function DeskHeader({
  activeTab,
  onTabChange,
  queueCount,
  linesCount,
  activeRound,
  dispatchers,
  activeDispatcher,
  busy,
  theme,
  onToggleTheme,
  onSelectDispatcher,
  onCreateDispatcher,
  onToggleShift,
  walkthroughActive = false,
  walkthroughTarget,
  onToggleWalkthrough,
}: DeskHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [newName, setNewName] = useState('');

  const highlightTabs = walkthroughActive && walkthroughTarget !== 'dispatchers';
  const onShiftCount = dispatchers.filter((d) => d.shift_state === 'ON_SHIFT').length;
  const activeOnShift = activeDispatcher?.shift_state === 'ON_SHIFT';

  const handleAddDispatcher = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (trimmed.length === 0) return;
    void onCreateDispatcher(trimmed).then(() => {
      setNewName('');
      setMenuOpen(false);
    });
  };

  return (
    <header
      className={
        menuOpen
          ? 'relative z-50 flex flex-col gap-4 border-b border-line bg-panel px-5 py-4 sm:px-6'
          : 'flex flex-col gap-4 border-b border-line bg-panel px-5 py-4 sm:px-6'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm bg-accent-quiet text-accent">
            <Radio aria-hidden="true" size={18} strokeWidth={1.75} />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold leading-tight tracking-tight text-ink">
              {UI_STRINGS.deskTitle}
            </h1>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-muted">
              <span
                aria-hidden="true"
                className={
                  activeRound !== null
                    ? 'desk-live-dot h-1.5 w-1.5 shrink-0 rounded-full bg-ok'
                    : 'h-1.5 w-1.5 shrink-0 rounded-full bg-ink-muted'
                }
              />
              <span className="truncate tabular-nums">
                {activeRound !== null
                  ? UI_STRINGS.deskRoundActiveCount(activeRound.targets.length)
                  : UI_STRINGS.deskRoundIdle}
              </span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div
            data-tour-target="dispatchers"
            className="relative flex items-center gap-1.5"
          >
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-expanded={menuOpen}
              aria-label={UI_STRINGS.deskDispatcherToggleLabel}
              className="desk-btn inline-flex h-8 items-center gap-2 rounded-sm border border-line bg-panel px-2.5 text-xs font-medium text-ink hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-quiet text-[10px] font-semibold text-accent">
                {activeDispatcher !== null
                  ? formatInitials(activeDispatcher.display_name)
                  : '?'}
              </span>
              <span className="max-w-[120px] truncate">
                {activeDispatcher !== null
                  ? activeDispatcher.display_name
                  : UI_STRINGS.deskActingAsPlaceholder}
              </span>
              <ChevronDown aria-hidden="true" size={13} strokeWidth={1.75} className="text-ink-muted" />
            </button>

            {activeDispatcher !== null ? (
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
                    ? 'desk-btn inline-flex h-8 items-center gap-1.5 rounded-sm bg-ok-soft px-2.5 text-xs font-medium text-ok focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50'
                    : 'desk-btn inline-flex h-8 items-center gap-1.5 rounded-sm bg-raised px-2.5 text-xs font-medium text-ink-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50'
                }
              >
                <span
                  aria-hidden="true"
                  className={
                    activeOnShift
                      ? 'h-1.5 w-1.5 rounded-full bg-ok'
                      : 'h-1.5 w-1.5 rounded-full bg-ink-muted'
                  }
                />
                <span>{activeOnShift ? UI_STRINGS.deskYouOnShift : UI_STRINGS.deskYouOffShift}</span>
              </button>
            ) : null}

            {menuOpen ? (
              <div className="desk-shell-surface absolute right-0 top-10 z-[60] w-60 overflow-hidden p-1.5">
                <p className="px-2.5 py-1.5 text-[11px] font-medium text-ink-muted">
                  {UI_STRINGS.deskActingAsLabel}
                </p>
                {dispatchers.length > 0 ? (
                  <ul className="max-h-44 overflow-y-auto">
                    {dispatchers.map((dispatcher) => {
                      const isCurrent = activeDispatcher?.id === dispatcher.id;
                      const isOnShift = dispatcher.shift_state === 'ON_SHIFT';
                      return (
                        <li key={dispatcher.id}>
                          <button
                            type="button"
                            onClick={() => {
                              onSelectDispatcher(dispatcher.id);
                              setMenuOpen(false);
                            }}
                            className={
                              isCurrent
                                ? 'flex w-full items-center justify-between gap-2 rounded-sm bg-accent-quiet px-2.5 py-2 text-left text-xs font-medium text-accent'
                                : 'flex w-full items-center justify-between gap-2 rounded-sm px-2.5 py-2 text-left text-xs text-ink hover:bg-raised'
                            }
                          >
                            <span className="truncate">{dispatcher.display_name}</span>
                            <span
                              aria-hidden="true"
                              className={
                                isOnShift
                                  ? 'h-1.5 w-1.5 shrink-0 rounded-full bg-ok'
                                  : 'h-1.5 w-1.5 shrink-0 rounded-full bg-ink-muted/50'
                              }
                            />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                <form
                  onSubmit={handleAddDispatcher}
                  className="mt-1.5 flex items-center gap-1.5 border-t border-line px-1.5 pt-2"
                >
                  <input
                    type="text"
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    placeholder={UI_STRINGS.deskAddDispatcherPlaceholder}
                    aria-label={UI_STRINGS.deskAddDispatcherButton}
                    className="desk-input h-8 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-2.5 text-xs text-ink placeholder:text-ink-muted"
                  />
                  <button
                    type="submit"
                    disabled={busy || newName.trim().length === 0}
                    aria-label={UI_STRINGS.deskAddDispatcherButton}
                    className="desk-btn inline-flex h-8 shrink-0 items-center gap-1 rounded-sm bg-accent px-2 text-xs font-medium text-on-accent hover:bg-accent-strong disabled:opacity-50"
                  >
                    <Plus aria-hidden="true" size={13} strokeWidth={2} />
                    <span>{UI_STRINGS.deskAddDispatcherShort}</span>
                  </button>
                </form>
              </div>
            ) : null}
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
