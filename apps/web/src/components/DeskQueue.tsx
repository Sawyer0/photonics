import { CheckCircle2 } from 'lucide-react';
import type { EscalationQueueItem } from '@swarm-voice/contracts';
import { formatDurationSeconds } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface DeskQueueProps {
  readonly items: readonly EscalationQueueItem[];
  readonly selectedItemId: string | null;
  readonly onSelect: (itemId: string) => void;
  readonly onStartRound?: () => void;
  readonly busy?: boolean;
}

function severityDotClass(severity: EscalationQueueItem['severity']): string {
  return severity === 'RED' ? 'bg-danger' : 'bg-warning';
}

function severityLabel(severity: EscalationQueueItem['severity']): string {
  return severity === 'RED' ? UI_STRINGS.deskSeverityUrgent : UI_STRINGS.deskSeverityReview;
}

export function DeskQueue({
  items,
  selectedItemId,
  onSelect,
  onStartRound,
  busy = false,
}: DeskQueueProps) {
  if (items.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-ok-soft text-ok">
          <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
        </div>
        <h3 className="mt-3 text-sm font-semibold text-ink">{UI_STRINGS.deskEmptyQueueTitle}</h3>
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-ink-muted">
          {UI_STRINGS.deskEmptyQueueBody}
        </p>
        {onStartRound && (
          <button
            type="button"
            disabled={busy}
            onClick={onStartRound}
            className="desk-btn mt-4 rounded-sm bg-accent px-3.5 py-2 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel disabled:opacity-50"
          >
            {busy ? UI_STRINGS.deskRoundStarting : UI_STRINGS.deskRoundStart}
          </button>
        )}
      </div>
    );
  }

  return (
    <ul className="divide-y divide-line">
      {items.map((item) => {
        const isSelected = selectedItemId === item.id;
        const displayName = item.driver_name ?? item.load_id ?? item.call_id;
        return (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onSelect(item.id)}
              aria-pressed={isSelected}
              className={`w-full px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                isSelected ? 'bg-accent-quiet' : 'hover:bg-raised'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${severityDotClass(item.severity)}`}
                    aria-hidden="true"
                  />
                  <span className="truncate text-sm font-medium text-ink">{displayName}</span>
                  <span className="sr-only">{severityLabel(item.severity)}</span>
                </div>
                <span className="shrink-0 text-xs font-medium tabular-nums text-ink-muted">
                  {formatDurationSeconds(item.wait_seconds)}
                </span>
              </div>
              <p className="mt-1 truncate pl-[18px] text-xs text-ink-2">{item.reason}</p>
              <div className="mt-1.5 flex items-center gap-2 pl-[18px] text-[11px] text-ink-muted">
                {item.load_id && <span className="tabular-nums">{item.load_id}</span>}
                {item.load_id && <span aria-hidden="true">·</span>}
                <span>{item.state}</span>
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
