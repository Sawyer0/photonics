import type { CallStatus, CheckinRound, Driver } from '@swarm-voice/contracts';
import { Play, Radio } from 'lucide-react';
import { UI_STRINGS } from '../strings';

export interface DeskRoundPanelProps {
  readonly activeRound: CheckinRound | null;
  readonly drivers: readonly Driver[];
  readonly selectedDriverIds: readonly string[];
  readonly busy: boolean;
  readonly onToggleDriver: (driverId: string) => void;
  readonly onToggleAllDrivers: () => void;
  readonly onStartRound: () => void;
}

const CALL_STATUS_DOT_CLASS: Readonly<Record<CallStatus, string>> = {
  QUEUED: 'bg-ink-muted',
  DIALING: 'bg-accent desk-live-dot',
  RINGING: 'bg-accent desk-live-dot',
  IN_PROGRESS: 'bg-ok desk-live-dot',
  ON_HOLD: 'bg-warning',
  ON_REMOTE_HOLD: 'bg-warning',
  OFFER_EXTRACTED: 'bg-ok',
  AWAITING_USER_INFO: 'bg-warning',
  CALLBACK_SCHEDULED: 'bg-warning',
  COMPLETED: 'bg-ok',
  DECLINED: 'bg-danger',
  FAILED: 'bg-danger',
  ABORTED: 'bg-danger',
};

const CALL_STATUS_BADGE_CLASS: Readonly<Record<CallStatus, string>> = {
  QUEUED: 'bg-raised text-ink-muted',
  DIALING: 'bg-accent-quiet text-accent',
  RINGING: 'bg-accent-quiet text-accent',
  IN_PROGRESS: 'bg-ok-soft text-ok',
  ON_HOLD: 'bg-warning-soft text-warning',
  ON_REMOTE_HOLD: 'bg-warning-soft text-warning',
  OFFER_EXTRACTED: 'bg-ok-soft text-ok',
  AWAITING_USER_INFO: 'bg-warning-soft text-warning',
  CALLBACK_SCHEDULED: 'bg-warning-soft text-warning',
  COMPLETED: 'bg-ok-soft text-ok',
  DECLINED: 'bg-danger-soft text-danger',
  FAILED: 'bg-danger-soft text-danger',
  ABORTED: 'bg-danger-soft text-danger',
};

function formatCallStatus(status: CallStatus): string {
  return status.replaceAll('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

export function DeskRoundPanel({
  activeRound,
  drivers,
  selectedDriverIds,
  busy,
  onToggleDriver,
  onToggleAllDrivers,
  onStartRound,
}: DeskRoundPanelProps) {
  const selectedSet = new Set(selectedDriverIds);
  const allSelected = drivers.length > 0 && selectedDriverIds.length === drivers.length;
  const startDisabled = busy || (drivers.length > 0 && selectedDriverIds.length === 0);
  const startLabel = busy
    ? UI_STRINGS.deskRoundStarting
    : drivers.length > 0
      ? UI_STRINGS.deskRoundStartCount(selectedDriverIds.length)
      : UI_STRINGS.deskRoundStart;

  if ((activeRound === null || activeRound.targets.length === 0) && drivers.length === 0) {
    return (
      <section className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-quiet text-accent">
          <Radio aria-hidden="true" size={20} strokeWidth={1.75} />
        </div>
        <h2 className="mt-3 text-sm font-semibold text-ink">
          {UI_STRINGS.deskRoundTitle}
        </h2>
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-ink-muted">
          {UI_STRINGS.deskRoundNone}
        </p>
        <button
          type="button"
          disabled={startDisabled}
          onClick={onStartRound}
          className="desk-btn mt-4 inline-flex h-9 items-center gap-1.5 rounded-sm bg-accent px-4 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Play aria-hidden="true" size={13} strokeWidth={2} />
          <span>{startLabel}</span>
        </button>
      </section>
    );
  }

  const liveCount =
    activeRound?.targets.filter(
      (t) =>
        t.call_status === 'IN_PROGRESS' ||
        t.call_status === 'DIALING' ||
        t.call_status === 'RINGING',
    ).length ?? 0;
  const completedCount =
    activeRound?.targets.filter((t) => t.call_status === 'COMPLETED').length ?? 0;
  const attentionCount =
    activeRound?.targets.filter(
      (t) =>
        t.call_status === 'FAILED' ||
        t.call_status === 'DECLINED' ||
        t.call_status === 'AWAITING_USER_INFO' ||
        t.call_status === 'ON_HOLD',
    ).length ?? 0;

  return (
    <section className="flex flex-1 flex-col gap-5 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-ink">
            {UI_STRINGS.deskRoundTitle}
          </h2>
          <p className="mt-0.5 text-xs text-ink-muted">
            {activeRound !== null
              ? UI_STRINGS.deskRoundSummary(activeRound.targets.length)
              : UI_STRINGS.deskRoundNone}
          </p>
        </div>

        <button
          type="button"
          disabled={startDisabled}
          onClick={onStartRound}
          className="desk-btn inline-flex h-9 items-center gap-1.5 rounded-sm bg-accent px-3.5 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Play aria-hidden="true" size={13} strokeWidth={2} />
          <span>{startLabel}</span>
        </button>
      </div>

      {activeRound !== null && activeRound.targets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-ok-soft px-2.5 py-1 font-medium text-ok">
            <span aria-hidden="true" className="desk-live-dot h-1.5 w-1.5 rounded-full bg-ok" />
            {liveCount} active
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-raised px-2.5 py-1 font-medium text-ink-2">
            {completedCount} completed
          </span>
          {attentionCount > 0 ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-warning-soft px-2.5 py-1 font-medium text-warning">
              {attentionCount} needs attention
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[1fr_280px] lg:items-start">
        {activeRound !== null && activeRound.targets.length > 0 ? (
          <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
            {activeRound.targets.map((target) => (
              <li
                key={target.driver_id}
                className="flex min-h-[var(--desk-row-min-h)] items-center justify-between gap-3 px-4 py-3"
              >
                <span className="truncate text-sm font-medium text-ink">
                  {target.driver_name}
                </span>
                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${CALL_STATUS_BADGE_CLASS[target.call_status]}`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${CALL_STATUS_DOT_CLASS[target.call_status]}`}
                  />
                  <span>{formatCallStatus(target.call_status)}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex flex-col items-center justify-center rounded-lg border border-line bg-panel px-6 py-10 text-center">
            <Radio aria-hidden="true" size={18} strokeWidth={1.75} className="text-ink-muted" />
            <p className="mt-2 text-xs text-ink-muted">{UI_STRINGS.deskRoundNone}</p>
          </div>
        )}

        {drivers.length > 0 ? (
          <fieldset className="overflow-hidden rounded-lg border border-line bg-raised">
            <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
              <legend className="text-xs font-medium text-ink-2">
                {UI_STRINGS.deskRoundSelectDrivers}
              </legend>
              <button
                type="button"
                onClick={onToggleAllDrivers}
                className="text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {allSelected ? UI_STRINGS.deskRoundClearSelection : UI_STRINGS.deskRoundSelectAll}
              </button>
            </div>
            <ul className="divide-y divide-line">
              {drivers.map((driver) => {
                const checked = selectedSet.has(driver.id);
                return (
                  <li key={driver.id}>
                    <label className="flex cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-sm text-ink hover:bg-panel/60">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => onToggleDriver(driver.id)}
                        className="h-4 w-4 rounded border-line accent-accent"
                      />
                      <span className="min-w-0 flex-1 truncate">{driver.display_name}</span>
                      {driver.load_id !== null ? (
                        <span className="shrink-0 text-xs tabular-nums text-ink-muted">
                          {driver.load_id}
                        </span>
                      ) : null}
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        ) : null}
      </div>
    </section>
  );
}
