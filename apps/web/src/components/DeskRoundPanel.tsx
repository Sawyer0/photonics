import type { CallStatus, CheckinRound } from '@swarm-voice/contracts';
import { Play } from 'lucide-react';
import { UI_STRINGS } from '../strings';

export interface DeskRoundPanelProps {
  readonly activeRound: CheckinRound | null;
  readonly busy: boolean;
  readonly onStartRound: () => void;
}

const CALL_STATUS_DOT_CLASS: Readonly<Record<CallStatus, string>> = {
  QUEUED: 'bg-ink-muted',
  DIALING: 'bg-accent',
  RINGING: 'bg-accent',
  IN_PROGRESS: 'bg-ok',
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

export function DeskRoundPanel({
  activeRound,
  busy,
  onStartRound,
}: DeskRoundPanelProps) {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-ink">
            {UI_STRINGS.deskRoundTitle}
          </h2>
          <p className="mt-0.5 text-sm text-ink-muted">
            {activeRound !== null
              ? UI_STRINGS.deskRoundSummary(activeRound.targets.length)
              : UI_STRINGS.deskRoundNone}
          </p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={onStartRound}
          className="desk-btn inline-flex h-9 items-center gap-1.5 rounded-sm bg-accent px-3.5 text-sm font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Play aria-hidden="true" size={14} strokeWidth={2} />
          <span>{busy ? UI_STRINGS.deskRoundStarting : UI_STRINGS.deskRoundStart}</span>
        </button>
      </div>

      {activeRound !== null && activeRound.targets.length > 0 ? (
        <ul className="desk-shell-surface divide-y divide-line overflow-hidden">
          {activeRound.targets.map((target) => (
            <li
              key={target.driver_id}
              className="flex min-h-[var(--desk-row-min-h)] items-center justify-between gap-3 px-[var(--desk-row-px)] py-[var(--desk-row-py)]"
            >
              <span className="truncate text-sm font-medium text-ink">
                {target.driver_name}
              </span>
              <span className="inline-flex shrink-0 items-center gap-2 text-xs font-medium text-ink-2">
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 rounded-full ${CALL_STATUS_DOT_CLASS[target.call_status]}`}
                />
                <span>{target.call_status}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
