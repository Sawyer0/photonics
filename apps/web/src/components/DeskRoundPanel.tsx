import { useId, useState, type FormEvent } from 'react';
import type { CallStatus, CheckinRound, Driver } from '@swarm-voice/contracts';
import { Play, Radio, Send } from 'lucide-react';
import { UI_STRINGS } from '../strings';

export interface DeskRoundPanelProps {
  readonly activeRound: CheckinRound | null;
  readonly drivers: readonly Driver[];
  readonly selectedDriverIds: readonly string[];
  readonly busy: boolean;
  readonly onToggleDriver: (driverId: string) => void;
  readonly onToggleAllDrivers: () => void;
  readonly onStartRound: () => void;
  readonly onRelayToCalls: (targetCallIds: readonly string[], message: string) => Promise<number>;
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

const TERMINAL_CALL_STATUSES: ReadonlySet<CallStatus> = new Set([
  'COMPLETED',
  'DECLINED',
  'FAILED',
  'ABORTED',
]);

function formatCallStatus(status: CallStatus): string {
  return status.replaceAll('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

interface ActiveRoundListProps {
  readonly activeRound: CheckinRound;
  readonly busy: boolean;
  readonly onRelayToCalls: (targetCallIds: readonly string[], message: string) => Promise<number>;
}

function ActiveRoundList({ activeRound, busy, onRelayToCalls }: ActiveRoundListProps) {
  const [relayDraft, setRelayDraft] = useState('');
  const [relayFeedback, setRelayFeedback] = useState<string | null>(null);
  const [deselectedCallIds, setDeselectedCallIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const relayInputId = useId();

  const targetCallIds = activeRound.targets
    .filter((t) => !TERMINAL_CALL_STATUSES.has(t.call_status))
    .map((t) => t.target_call_id)
    .filter((id) => !deselectedCallIds.has(id));

  const toggleCall = (callId: string) => {
    setDeselectedCallIds((prev) => {
      const next = new Set(prev);
      if (next.has(callId)) {
        next.delete(callId);
      } else {
        next.add(callId);
      }
      return next;
    });
  };

  const handleRelaySubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const message = relayDraft.trim();
    if (message.length === 0 || targetCallIds.length === 0) return;
    setRelayFeedback(null);
    void onRelayToCalls(targetCallIds, message)
      .then((relayedCount) => {
        setRelayDraft('');
        setRelayFeedback(
          relayedCount > 0
            ? UI_STRINGS.deskRelaySent(relayedCount)
            : UI_STRINGS.deskRelayNoneLive,
        );
      })
      .catch(() => {
        setRelayFeedback(UI_STRINGS.deskActionFailed);
      });
  };

  return (
    <section className="flex flex-1 flex-col gap-5 p-5 sm:p-6">
      <h2 className="text-base font-semibold tracking-tight text-ink">
        {UI_STRINGS.deskRoundTitle}
      </h2>

      <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
        {activeRound.targets.map((target) => {
          const isTerminal = TERMINAL_CALL_STATUSES.has(target.call_status);
          const checked = !isTerminal && !deselectedCallIds.has(target.target_call_id);
          return (
            <li key={target.driver_id}>
              <label
                className={
                  isTerminal
                    ? 'flex min-h-[var(--desk-row-min-h)] cursor-not-allowed items-center justify-between gap-3 px-4 py-3 opacity-60'
                    : 'flex min-h-[var(--desk-row-min-h)] cursor-pointer items-center justify-between gap-3 px-4 py-3 hover:bg-raised/50'
                }
              >
                <div className="flex min-w-0 items-center gap-3">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={isTerminal}
                    onChange={() => toggleCall(target.target_call_id)}
                    className="h-4 w-4 rounded border-line accent-accent disabled:cursor-not-allowed"
                  />
                  <span className="truncate text-sm font-medium text-ink">
                    {target.driver_name}
                  </span>
                </div>
                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${CALL_STATUS_BADGE_CLASS[target.call_status]}`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${CALL_STATUS_DOT_CLASS[target.call_status]}`}
                  />
                  <span>{formatCallStatus(target.call_status)}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>

      <form onSubmit={handleRelaySubmit} className="mt-auto flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <label htmlFor={relayInputId} className="sr-only">
            {UI_STRINGS.deskRelayPlaceholder}
          </label>
          <input
            id={relayInputId}
            type="text"
            value={relayDraft}
            onChange={(event) => setRelayDraft(event.target.value)}
            placeholder={UI_STRINGS.deskRelayPlaceholder}
            className="desk-input h-9 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-3 text-sm text-ink placeholder:text-ink-muted"
          />
          <button
            type="submit"
            disabled={busy || relayDraft.trim().length === 0 || targetCallIds.length === 0}
            className="desk-btn inline-flex h-9 shrink-0 items-center gap-1.5 rounded-sm bg-accent px-3.5 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send aria-hidden="true" size={13} strokeWidth={1.75} />
            <span>{busy ? UI_STRINGS.deskRelaySending : UI_STRINGS.deskRelayButton}</span>
          </button>
        </div>
        {relayFeedback !== null ? (
          <p role="status" aria-live="polite" className="text-xs text-ink-muted">
            {relayFeedback}
          </p>
        ) : null}
      </form>
    </section>
  );
}

export function DeskRoundPanel({
  activeRound,
  drivers,
  selectedDriverIds,
  busy,
  onToggleDriver,
  onToggleAllDrivers,
  onStartRound,
  onRelayToCalls,
}: DeskRoundPanelProps) {
  if (activeRound !== null && activeRound.targets.length > 0) {
    return (
      <ActiveRoundList
        key={activeRound.id}
        activeRound={activeRound}
        busy={busy}
        onRelayToCalls={onRelayToCalls}
      />
    );
  }

  if (drivers.length === 0) {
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
          disabled={busy}
          onClick={onStartRound}
          className="desk-btn mt-4 inline-flex h-9 items-center gap-1.5 rounded-sm bg-accent px-4 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Play aria-hidden="true" size={13} strokeWidth={2} />
          <span>{busy ? UI_STRINGS.deskRoundStarting : UI_STRINGS.deskRoundStart}</span>
        </button>
      </section>
    );
  }

  const selectedSet = new Set(selectedDriverIds);
  const allSelected = selectedDriverIds.length === drivers.length;
  const startDisabled = busy || selectedDriverIds.length === 0;
  const startLabel = busy
    ? UI_STRINGS.deskRoundStarting
    : UI_STRINGS.deskRoundStartCount(selectedDriverIds.length);
  const nameCounts = new Map<string, number>();
  for (const driver of drivers) {
    const key = driver.display_name.trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  return (
    <section className="flex flex-1 flex-col gap-5 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-ink">
            {UI_STRINGS.deskRoundTitle}
          </h2>
          <p className="mt-0.5 text-xs text-ink-muted">
            {UI_STRINGS.deskRoundSelectDrivers}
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

      <fieldset className="overflow-hidden rounded-lg border border-line bg-panel">
        <div className="flex items-center justify-between gap-2 border-b border-line bg-raised px-4 py-2.5">
          <legend className="text-xs font-medium text-ink-2">
            {UI_STRINGS.deskRosterTitle}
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
            const hasDuplicateName =
              (nameCounts.get(driver.display_name.trim().toLowerCase()) ?? 0) > 1;
            return (
              <li key={driver.id}>
                <label className="flex min-h-[var(--desk-row-min-h)] cursor-pointer items-center gap-3 px-4 py-3 text-sm text-ink hover:bg-raised/60">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggleDriver(driver.id)}
                    className="h-4 w-4 rounded border-line accent-accent"
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {driver.display_name}
                  </span>
                  {hasDuplicateName && driver.load_id !== null ? (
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
    </section>
  );
}
