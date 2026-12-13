import type { EscalationQueueItem, EscalationSeverity } from '@swarm-voice/contracts';
import { formatDurationSeconds } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface DeskQueueProps {
  readonly items: readonly EscalationQueueItem[];
  readonly selectedId: string | null;
  readonly onSelect: (itemId: string) => void;
}

const SEVERITY_CLASSES: Readonly<Record<EscalationSeverity, string>> = {
  RED: 'bg-status-danger/20 text-status-danger',
  AMBER: 'bg-status-locked/20 text-status-locked',
};

function severityLabel(severity: EscalationSeverity): string {
  return severity === 'RED'
    ? UI_STRINGS.deskSeverityRed
    : UI_STRINGS.deskSeverityAmber;
}

export function DeskQueue({ items, selectedId, onSelect }: DeskQueueProps) {
  if (items.length === 0) {
    return (
      <p className="rounded-xl border border-surface-muted bg-surface-panel p-4 text-sm text-ink-secondary">
        {UI_STRINGS.deskEmptyQueue}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-2" aria-label={UI_STRINGS.deskSectionTitle}>
      {items.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            onClick={() => onSelect(item.id)}
            aria-current={selectedId === item.id ? 'true' : undefined}
            className={`w-full rounded-xl border p-3 text-left transition focus:outline-none focus:ring-2 focus:ring-accent-primary ${
              selectedId === item.id
                ? 'border-accent-primary bg-surface-elevated'
                : 'border-surface-muted bg-surface-panel hover:bg-surface-elevated'
            }`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded px-2 py-0.5 text-xs font-semibold ${SEVERITY_CLASSES[item.severity]}`}
              >
                {severityLabel(item.severity)}
              </span>
              {item.position !== null ? (
                <span className="text-xs text-ink-muted">
                  {UI_STRINGS.deskPositionLabel(item.position)}
                </span>
              ) : null}
              <span className="text-sm font-semibold text-ink-primary">
                {item.driver_name ?? item.call_id}
              </span>
              {item.load_id !== null ? (
                <span className="text-xs text-ink-secondary">{item.load_id}</span>
              ) : null}
              {item.timeout_count > 0 ? (
                <span className="rounded bg-status-hold/20 px-2 py-0.5 text-xs font-semibold text-status-hold">
                  {UI_STRINGS.deskTimeoutMark(item.timeout_count)}
                </span>
              ) : null}
              <span className="ml-auto text-xs text-ink-muted">
                {UI_STRINGS.deskWaitLabel}{' '}
                {formatDurationSeconds(item.wait_seconds)}
              </span>
            </div>
            <p className="mt-1 line-clamp-2 text-xs text-ink-secondary">
              {item.summary ?? item.reason}
            </p>
          </button>
        </li>
      ))}
    </ul>
  );
}
