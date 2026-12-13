import type { EscalationQueueItem } from '@swarm-voice/contracts';
import { Button } from 'react-aria-components';
import { ArrowRightLeft, Clock, PhoneCall } from 'lucide-react';
import { formatDurationSeconds } from '../lib/formatters';
import { UI_STRINGS } from '../strings';
import { LoadStatusBadge, loadStatusFromSeverity } from './LoadStatusBadge';

export interface DeskActiveCallCardProps {
  readonly item: EscalationQueueItem | null;
  readonly dispatcherName: string | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onTakeOver: () => void;
  readonly onReassign: () => void;
  readonly onCallback: () => void;
}

const ACTION_CLASS =
  'inline-flex items-center gap-1.5 rounded-sm border border-line bg-raised px-3 py-1.5 text-xs font-semibold text-ink outline-none transition-colors duration-[120ms] hover:bg-panel focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50';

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
    <section className="rounded-md border border-line bg-panel p-4">
      <h3 className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
        {UI_STRINGS.deskActiveCallTitle}
      </h3>
      {item === null ? (
        <p className="mt-2 text-sm text-ink-muted">
          {UI_STRINGS.deskNoActiveCall}
        </p>
      ) : (
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-semibold text-ink">
              {item.driver_name ?? item.call_id}
            </span>
            {item.load_id !== null ? (
              <span className="text-xs tabular-nums text-ink-muted">
                {item.load_id}
              </span>
            ) : null}
            <LoadStatusBadge status={loadStatusFromSeverity(item.severity)} />
          </div>
          <p className="text-sm text-ink-muted">{item.reason}</p>
          <p className="text-xs tabular-nums text-ink-muted">
            {UI_STRINGS.deskWaitLabel}{' '}
            {formatDurationSeconds(item.wait_seconds)}
            {dispatcherName !== null ? ` · ${dispatcherName}` : ''}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              isDisabled={busy}
              onPress={onTakeOver}
              className={`${ACTION_CLASS} border-accent bg-accent-quiet text-accent`}
            >
              <PhoneCall aria-hidden="true" size={14} strokeWidth={1.5} />
              {busy ? UI_STRINGS.deskTakingOver : UI_STRINGS.deskTakeOver}
            </Button>
            <Button isDisabled={busy} onPress={onReassign} className={ACTION_CLASS}>
              <ArrowRightLeft aria-hidden="true" size={14} strokeWidth={1.5} />
              {UI_STRINGS.deskReassign}
            </Button>
            <Button isDisabled={busy} onPress={onCallback} className={ACTION_CLASS}>
              <Clock aria-hidden="true" size={14} strokeWidth={1.5} />
              {UI_STRINGS.deskCallback}
            </Button>
          </div>
          {error !== null ? (
            <p
              role="status"
              aria-live="assertive"
              className="text-xs text-danger"
            >
              {error}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
