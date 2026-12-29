import type { CallStatus, CheckinRound } from '@swarm-voice/contracts';
import { Play, Radio } from 'lucide-react';
import { UI_STRINGS } from '../strings';

export interface DeskRoundPanelProps {
  readonly activeRound: CheckinRound | null;
  readonly busy: boolean;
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
  busy,
  onStartRound,
}: DeskRoundPanelProps) {
  if (activeRound === null || activeRound.targets.length === 0) {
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

  const liveCount = activeRound.targets.filter(
    (t) => t.call_status === 'IN_PROGRESS' || t.call_status === 'DIALING' || t.call_status === 'RINGING',
  ).length;
  const completedCount = activeRound.targets.filter((t) => t.call_status === 'COMPLETED').length;
  const attentionCount = activeRound.targets.filter(
    (t) =>
      t.call_status === 'FAILED' ||
      t.call_status === 'DECLINED' ||
      t.call_status === 'AWAITING_USER_INFO' ||
      t.call_status === 'ON_HOLD',
  ).length;

  return (
    <section className="flex flex-1 flex-col gap-5 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-ink">
            {UI_STRINGS.deskRoundTitle}
          </h2>
          <p className="mt-0.5 text-xs text-ink-muted">
            {UI_STRINGS.deskRoundSummary(activeRound.targets.length)}
          </p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={onStartRound}
          className="desk-btn inline-flex h-9 items-center gap-1.5 rounded-sm bg-accent px-3.5 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Play aria-hidden="true" size={13} strokeWidth={2} />
          <span>{busy ? UI_STRINGS.deskRoundStarting : UI_STRINGS.deskRoundStart}</span>
        </button>
      </div>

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
    </section>
  );
}
