import type { EscalationQueueItem } from '@swarm-voice/contracts';
import { formatDurationSeconds } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface DeskActiveCallCardProps {
  readonly item: EscalationQueueItem | null;
  readonly dispatcherName: string | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onTakeOver: () => void;
  readonly onReassign: () => void;
  readonly onCallback: () => void;
}

export function DeskActiveCallCard({
  item,
  dispatcherName,
  busy,
  error,
  onTakeOver,
  onReassign,
  onCallback,
}: DeskActiveCallCardProps) {
  return (
    <section className="rounded-xl border border-surface-muted bg-surface-panel p-4">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
        {UI_STRINGS.deskActiveCallTitle}
      </h3>
      {item === null ? (
        <p className="mt-2 text-sm text-ink-muted">{UI_STRINGS.deskNoActiveCall}</p>
      ) : (
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-semibold text-ink-primary">
              {item.driver_name ?? item.call_id}
            </span>
            {item.load_id !== null ? (
              <span className="text-xs text-ink-secondary">{item.load_id}</span>
            ) : null}
            <span className="rounded bg-surface-muted px-2 py-0.5 text-xs text-ink-secondary">
              {item.severity}
            </span>
          </div>
          <p className="text-sm text-ink-secondary">{item.reason}</p>
          <p className="text-xs text-ink-muted">
            {UI_STRINGS.deskWaitLabel}{' '}
            {formatDurationSeconds(item.wait_seconds)}
            {dispatcherName !== null ? ` · ${dispatcherName}` : ''}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onTakeOver}
              disabled={busy}
              className="rounded-lg bg-accent-primary px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? UI_STRINGS.deskTakingOver : UI_STRINGS.deskTakeOver}
            </button>
            <button
              type="button"
              onClick={onReassign}
              disabled={busy}
              className="rounded-lg border border-surface-muted bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              {UI_STRINGS.deskReassign}
            </button>
            <button
              type="button"
              onClick={onCallback}
              disabled={busy}
              className="rounded-lg border border-surface-muted bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              {UI_STRINGS.deskCallback}
            </button>
          </div>
          {error !== null ? (
            <p role="status" aria-live="assertive" className="text-xs text-status-danger">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
